import Foundation
import Network
import UIKit
import UniformTypeIdentifiers

/// A loopback HTTP server that the Shuttle player's WebView streams videos and audio through. WebKit's media loader
/// asks for bytes a little at a time, and over T3 Connect or cellular every request waits a round trip, so even a
/// small file stalls. The proxy answers WebKit's range requests from a bounded on-disk cache that it keeps filled
/// well ahead of the playhead with larger, parallel upstream requests, and it can fetch the start of a file before
/// it is played. What to fetch next follows from who is reading where right now (see `nextJob`): a seek gets the whole
/// link until it can play, then come other waiting readers, read-ahead and background prefetch (one at a time).
/// A file that was started keeps loading to its end, paused or not, and stays on disk across launches until newer files
/// need the room. A signed link that expired, or whose route is gone, is replaced by asking JS for a fresh one (`onRenew`).
/// It also serves files on this device (drafts not sent yet), which the WebView cannot read from its http page.
final class T3MediaProxy: NSObject, URLSessionDataDelegate {
  static let shared = T3MediaProxy()

  private static let chunkSize = 256 * 1024
  private static let demandRun = 2
  private static let aheadRun = 8
  /// Fetched alone after a jump, so the picture is not sharing the link with bytes nobody waits for yet.
  private static let runway = 8
  /// After a seek: about what AVPlayer wants before it plays on, in parallel because a relay can limit each request.
  private static let seekRunway = 12
  private static let seekRun = 4
  /// A new request this close past the last one carries on from it; farther away it is a jump.
  private static let near = 16
  private static let requestTimeout: TimeInterval = 10
  /// How long dropped or refused requests are tried again before the player is told the file cannot be loaded.
  private static let giveUpAfter: TimeInterval = 60
  /// How long a link the server refuses may wait for a fresh one that works.
  private static let giveUpRefusedAfter: TimeInterval = 20
  private static let renewEvery: TimeInterval = 5
  private static let cacheBudget = 4 * 1024 * 1024 * 1024
  /// The cache gives way rather than leave the device less than this.
  private static let spareDisk = 2 * 1024 * 1024 * 1024
  /// Enough for nearly every file to load to its end; a longer one loads this far past the playhead.
  private static let aheadBytes = 1024 * 1024 * 1024
  private static let shortDiskAheadBytes = 32 * 1024 * 1024
  private static let openFiles = 16
  private static let sampleSize = 16 * 1024

  private enum Priority { case demand, ahead, prefetch }

  private struct Job {
    let entry: Entry
    let chunks: Range<Int>
    let priority: Priority
  }

  private final class Entry {
    let id: String
    let key: String
    let path: URL
    var upstream: URL
    var size: Int?
    var contentType = "application/octet-stream"
    var have = Set<Int>()
    var busy = Set<Int>()
    var file: FileHandle?
    var lastUsed = Date()
    var prefetchChunks = 0
    /// Failed requests since the last chunk that arrived, when they began, and when to try again.
    var failures = 0
    var failingSince: Date?
    var retryAt = Date.distantPast
    /// When JS was last asked for a fresh link, and when one came.
    var renewAskedAt = Date.distantPast
    var renewedAt = Date.distantPast
    /// The link through which the cached bytes were last compared with the file.
    var checked: URL?
    /// A file on this device: read in place (never written, never evicted), every chunk present.
    var local = false

    init(id: String, key: String, upstream: URL, path: URL) {
      self.id = id
      self.key = key
      self.upstream = upstream
      self.path = path
    }

    var chunkCount: Int? { size.map { ($0 + T3MediaProxy.chunkSize - 1) / T3MediaProxy.chunkSize } }
  }

  /// A player's request for bytes, until it has them all or hangs up.
  private final class Reader {
    let entry: Entry
    let serial: Int
    var chunk: Int
    /// The last chunk asked for, if the request says.
    let last: Int?
    /// Asks for an exact piece. AVPlayer finishes no seek, not even a later one, until it has those it keeps open.
    let brief: Bool
    var sent = 0
    var waiting: ((Bool) -> Void)?

    init(entry: Entry, serial: Int, chunk: Int, last: Int?) {
      self.entry = entry
      self.serial = serial
      self.chunk = chunk
      self.last = last
      brief = last.map { $0 - chunk < T3MediaProxy.near } ?? false
    }
  }

  /// Where the film plays: the last place a player jumped to, and how far it has read from there.
  private struct Spot {
    let entry: Entry
    let start: Int
    var position: Int
    /// The newest reader here; an older one elsewhere is from before the jump.
    var serial: Int
    /// The seek that led here, if one did.
    let seek: Int?
    /// Until here the film gets the whole link. It moves on with what a seek reads until that lands: the player needs
    /// everything from the keyframe to some way past the target.
    private(set) var runway: Int
    var readAt = Date()

    init(_ reader: Reader, position: Int, seek: Int?) {
      entry = reader.entry
      start = reader.chunk
      self.position = position
      serial = reader.serial
      self.seek = seek
      runway = start + T3MediaProxy.runway
      if seek != nil { extendRunway() }
    }

    /// In whole runs, so it does not move on by single chunks.
    mutating func extendRunway() {
      let run = T3MediaProxy.seekRun
      runway = start + (position - start + run - 1) / run * run + T3MediaProxy.seekRunway
    }

    func holds(_ other: Entry, _ chunk: Int) -> Bool {
      other === entry && chunk >= start && chunk <= position + T3MediaProxy.near
    }
  }

  /// What the next launch needs to know about a cached file, kept next to it.
  private struct Record: Codable {
    let key: String
    let size: Int
    let contentType: String
    let lastUsed: Date
    /// Start and end (exclusive) of each run of chunks.
    let runs: [[Int]]
  }

  private final class Transfer {
    let job: Job
    let task: URLSessionDataTask
    var begin: Int
    var offset: Int
    var ok = false
    /// Trying again cannot help: the server refused, or its answer or the disk makes no sense.
    var rejected = false
    /// The server does not accept this link (any more); a fresh one may work.
    var refused = false

    init(job: Job, task: URLSessionDataTask) {
      self.job = job
      self.task = task
      begin = job.chunks.lowerBound * T3MediaProxy.chunkSize
      offset = begin
    }
  }

  private let queue = DispatchQueue(label: "t3.media-proxy")
  private var transfers: [Int: Transfer] = [:]
  private var listener: NWListener?
  private var port: UInt16 = 0
  private var entries: [String: Entry] = [:]
  private var idsByKey: [String: String] = [:]
  private var readers: [Int: Reader] = [:]
  private var lastSerial = 0
  private var spot: Spot?
  private var seeking = false
  private var seeks = 0
  private var prefetching: [Entry] = []
  private var unsaved: [Entry] = []
  private var saveScheduled = false
  private var diskIsShort = false
  private let directory: URL
  private lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    configuration.httpMaximumConnectionsPerHost = 6
    configuration.timeoutIntervalForRequest = 30
    let delegateQueue = OperationQueue()
    delegateQueue.underlyingQueue = queue
    delegateQueue.maxConcurrentOperationCount = 1
    return URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
  }()

  /// Called with the loopback URL of a file a player waits for that cannot be loaded.
  var onFailure: ((URL) -> Void)?
  /// Called with the loopback URL of a file whose bytes arrive again after failed requests.
  var onRecovery: ((URL) -> Void)?
  /// Called with the key of a file whose link stopped working; `renewed` takes the answer.
  var onRenew: ((String) -> Void)?
  /// Called with the loopback URL of a file that turned out to have changed; its old bytes are gone.
  var onReplaced: ((URL) -> Void)?

  override private init() {
    directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("t3-media", isDirectory: true)
    super.init()
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    restore()
    let center = NotificationCenter.default
    center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in
      self?.wake()
    }
    center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
      self?.queue.async { self?.save() }
    }
  }

  // MARK: - JS API

  /// The loopback URL for `upstream`, cached under `key` (the same key always gets the same URL, with its upstream
  /// replaced, so a re-signed URL keeps the cache). Nil if the server cannot listen.
  func url(key: String, upstream: String) -> String? {
    guard let target = URL(string: upstream), let scheme = target.scheme?.lowercased(),
          ["http", "https", "file"].contains(scheme) else {
      return nil
    }
    return queue.sync {
      guard let port = ensureListener() else { return nil }
      let found = scheme == "file" ? localEntry(key: key, file: target) : entry(key: key, upstream: target)
      guard let entry = found else { return nil }
      // Only here: a tile on screen also brings each new link (`prefetch`), which would keep a dead file waiting for good.
      forgetFailures(entry)
      return Self.address(entry, port: port)
    }
  }

  /// The engine starts a seek, or it landed: until then a new reader elsewhere in the file shows the new spot.
  func seek(pending: Bool) {
    queue.async {
      self.seeking = pending
      if pending { self.seeks += 1 }
    }
  }

  /// The app may have been suspended for hours: iOS can have closed the listener's socket without a word, and time spent
  /// suspended says nothing about whether a file can be fetched. Calls `done` once the loopback URLs answer again.
  func wake(_ done: (() -> Void)? = nil) {
    queue.async {
      for entry in self.entries.values where entry.failingSince != nil {
        self.forgetFailures(entry)
        entry.renewAskedAt = .distantPast
      }
      self.pump()
      guard let listener = self.listener, let port = NWEndpoint.Port(rawValue: self.port), self.port != 0 else {
        _ = self.ensureListener()
        done?()
        return
      }
      let probe = NWConnection(host: .ipv4(.loopback), port: port, using: .tcp)
      var settled = false
      let settle = { (alive: Bool) in
        guard !settled else { return }
        settled = true
        probe.cancel()
        if !alive, self.listener === listener {
          listener.cancel()
          self.listener = nil
        }
        _ = self.ensureListener()
        done?()
      }
      probe.stateUpdateHandler = { state in
        switch state {
        case .ready: settle(true)
        case .waiting, .failed: settle(false)
        default: break
        }
      }
      probe.start(queue: self.queue)
      self.queue.asyncAfter(deadline: .now() + 1) { settle(false) }
    }
  }

  /// `url` as it is now: the port changes if another process took it while the listener was gone.
  func current(_ url: URL) -> URL {
    queue.sync {
      guard let id = Self.id(inPath: url.path), let entry = entries[id], let port = ensureListener() else { return url }
      return URL(string: Self.address(entry, port: port)) ?? url
    }
  }

  /// JS's answer to `onRenew`: a fresh link to the same file.
  func renewed(key: String, upstream: String) {
    guard let target = URL(string: upstream) else { return }
    queue.async {
      guard let id = self.idsByKey[key], let entry = self.entries[id], !entry.local else { return }
      entry.upstream = target
      entry.renewedAt = Date()
      entry.retryAt = .distantPast
      self.verify(entry)
      self.pump()
    }
  }

  private static func id(inPath path: String) -> String? {
    guard path.hasPrefix("/m/") else { return nil }
    return path.dropFirst(3).split(separator: ".").first.map(String.init)
  }

  private static func address(_ entry: Entry, port: UInt16) -> String {
    let ext = entry.upstream.pathExtension
    return "http://127.0.0.1:\(port)/m/\(entry.id)\(ext.isEmpty ? "" : ".\(ext)")"
  }

  /// Quietly fetches the first `bytes` of a file so pressing play starts at once.
  func prefetch(key: String, upstream: String, bytes: Int) {
    guard let target = URL(string: upstream), ["http", "https"].contains(target.scheme?.lowercased() ?? "") else {
      return
    }
    queue.async {
      let entry = self.entry(key: key, upstream: target)
      entry.prefetchChunks = max(entry.prefetchChunks, (bytes + Self.chunkSize - 1) / Self.chunkSize)
      if !self.prefetching.contains(where: { $0 === entry }) { self.prefetching.append(entry) }
      self.pump()
    }
  }

  func cancelPrefetch(key: String) {
    queue.async {
      guard let id = self.idsByKey[key], let entry = self.entries[id] else { return }
      self.stopPrefetch(entry)
    }
  }

  // MARK: - Entries and cache

  private func entry(key: String, upstream: URL) -> Entry {
    if let id = idsByKey[key], let existing = entries[id] {
      existing.upstream = upstream
      existing.lastUsed = Date()
      verify(existing)
      return existing
    }
    let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let created = Entry(id: id, key: key, upstream: upstream, path: directory.appendingPathComponent(id))
    entries[id] = created
    idsByKey[key] = id
    return created
  }

  private func forgetFailures(_ entry: Entry) {
    entry.failures = 0
    entry.failingSince = nil
    entry.retryAt = .distantPast
  }

  private func discard(_ entry: Entry) {
    entry.have.removeAll()
    entry.checked = nil
    try? entry.file?.close()
    entry.file = nil
    try? FileManager.default.removeItem(at: entry.path)
    try? FileManager.default.removeItem(at: entry.path.appendingPathExtension("json"))
  }

  private func replaced(_ entry: Entry) {
    discard(entry)
    if let url = URL(string: Self.address(entry, port: port)) { onReplaced?(url) }
  }

  /// A file can be written again under the same link, and the server sends nothing that tells. So the first use of each
  /// new link compares the size and three samples of what is cached with the file, while the cache already plays.
  private func verify(_ entry: Entry) {
    guard !entry.local, entry.checked != entry.upstream, let size = entry.size, !entry.have.isEmpty else { return }
    let link = entry.upstream
    entry.checked = link
    let cached = entry.have.sorted()
    for chunk in Set([cached[0], cached[cached.count / 2], cached[cached.count - 1]]) {
      let offset = chunk * Self.chunkSize
      let length = min(Self.sampleSize, size - offset)
      guard length > 0 else { continue }
      var request = URLRequest(url: link)
      request.setValue("bytes=\(offset)-\(offset + length - 1)", forHTTPHeaderField: "Range")
      request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
      session.dataTask(with: request) { [weak self] data, response, _ in
        guard let self, entry.checked == link else { return }
        guard let data, let http = response as? HTTPURLResponse, http.statusCode == 206 || http.statusCode == 416 else {
          entry.checked = nil
          return
        }
        guard entry.size == size, entry.have.contains(chunk) else { return }
        let total = (http.value(forHTTPHeaderField: "Content-Range") ?? "").split(separator: "/").last.flatMap { Int($0) }
        let same = http.statusCode == 206 && total == size && data == self.read(entry, offset: offset, length: length)
        if !same {
          self.replaced(entry)
          self.pump()
        }
      }.resume()
    }
  }

  // MARK: - Kept across launches

  private func restore() {
    let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
    var known = Set<String>()
    for file in files where file.pathExtension == "json" {
      let id = file.deletingPathExtension().lastPathComponent
      let path = directory.appendingPathComponent(id)
      guard let data = try? Data(contentsOf: file), let record = try? JSONDecoder().decode(Record.self, from: data),
            let size = Self.saneSize(record.size), FileManager.default.fileExists(atPath: path.path),
            // No link yet: the first use brings one.
            let nowhere = URL(string: "http://127.0.0.1:9/") else { continue }
      let entry = Entry(id: id, key: record.key, upstream: nowhere, path: path)
      entry.size = size
      entry.contentType = record.contentType
      entry.lastUsed = record.lastUsed
      let count = entry.chunkCount ?? 0
      for run in record.runs where run.count == 2 && run[0] >= 0 && run[0] < run[1] && run[1] <= count {
        entry.have.formUnion(run[0]..<run[1])
      }
      entries[id] = entry
      idsByKey[record.key] = id
      known.insert(id)
    }
    for file in files where !known.contains(file.deletingPathExtension().lastPathComponent) {
      try? FileManager.default.removeItem(at: file)
    }
  }

  private func saveSoon(_ entry: Entry) {
    if !unsaved.contains(where: { $0 === entry }) { unsaved.append(entry) }
    guard !saveScheduled else { return }
    saveScheduled = true
    queue.asyncAfter(deadline: .now() + 2) {
      self.saveScheduled = false
      self.save()
    }
  }

  private func save() {
    for entry in unsaved {
      guard let size = entry.size, !entry.have.isEmpty else { continue }
      var runs: [[Int]] = []
      for chunk in entry.have.sorted() {
        if let last = runs.last, last[1] == chunk { runs[runs.count - 1][1] = chunk + 1 } else { runs.append([chunk, chunk + 1]) }
      }
      let record = Record(key: entry.key, size: size, contentType: entry.contentType, lastUsed: entry.lastUsed, runs: runs)
      try? JSONEncoder().encode(record).write(to: entry.path.appendingPathExtension("json"), options: .atomic)
    }
    unsaved = []
  }

  private func localEntry(key: String, file: URL) -> Entry? {
    let localKey = "file:\(key)"
    if let id = idsByKey[localKey], let existing = entries[id], existing.upstream == file {
      existing.lastUsed = Date()
      return existing
    }
    let attributes = try? FileManager.default.attributesOfItem(atPath: file.path)
    guard let bytes = (attributes?[.size] as? NSNumber)?.intValue, let size = Self.saneSize(bytes),
          let handle = try? FileHandle(forReadingFrom: file) else { return nil }
    let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let created = Entry(id: id, key: localKey, upstream: file, path: directory.appendingPathComponent(id))
    created.local = true
    created.size = size
    created.file = handle
    created.contentType = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    created.have = Set(0..<(created.chunkCount ?? 0))
    entries[id] = created
    idsByKey[localKey] = id
    return created
  }

  /// Opened when needed, and only a few at a time: the cache can hold more files than an app may have open.
  private func open(_ entry: Entry) -> FileHandle? {
    if let file = entry.file { return file }
    let idle = entries.values.filter { !$0.local && $0.file != nil }.sorted { $0.lastUsed > $1.lastUsed }
    for other in idle.dropFirst(Self.openFiles - 1) {
      try? other.file?.close()
      other.file = nil
    }
    entry.file = try? FileHandle(forUpdating: entry.path)
    return entry.file
  }

  private func write(_ data: Data, at offset: Int, to entry: Entry) -> Bool {
    if entry.have.isEmpty, entry.file == nil {
      FileManager.default.createFile(atPath: entry.path.path, contents: nil)
    }
    guard let file = open(entry) else { return false }
    do {
      try file.seek(toOffset: UInt64(offset))
      try file.write(contentsOf: data)
      return true
    } catch {
      return false
    }
  }

  private func read(_ entry: Entry, offset: Int, length: Int) -> Data? {
    guard let file = open(entry) else { return nil }
    do {
      try file.seek(toOffset: UInt64(offset))
      return try file.read(upToCount: length)
    } catch {
      return nil
    }
  }

  private func evictIfNeeded() {
    let cached = entries.values.filter { !$0.local }
    var total = cached.reduce(0) { $0 + $1.have.count * Self.chunkSize }
    let disk = try? FileManager.default.attributesOfFileSystem(forPath: directory.path)
    let free = (disk?[.systemFreeSize] as? NSNumber)?.intValue ?? Self.cacheBudget
    diskIsShort = free < Self.spareDisk
    let budget = min(Self.cacheBudget, max(0, total + free - Self.spareDisk))
    guard total > budget else { return }
    for entry in cached.sorted(by: { $0.lastUsed < $1.lastUsed })
    where spot?.entry !== entry && !readers.values.contains(where: { $0.entry === entry }) {
      total -= entry.have.count * Self.chunkSize
      discard(entry)
      if total <= budget { return }
    }
  }

  // MARK: - Upstream scheduling

  private func isFree(_ entry: Entry, _ chunk: Int) -> Bool {
    !entry.have.contains(chunk) && !entry.busy.contains(chunk)
  }

  /// The chunks to fetch from `first`: up to `run`, stopping at the end or at one already here or on its way.
  private func job(_ entry: Entry, from first: Int, run: Int, _ priority: Priority) -> Job? {
    guard entry.retryAt <= Date() else { return nil }
    let limit = min(first + run, entry.chunkCount ?? Int.max)
    var end = first
    while end < limit, isFree(entry, end) { end += 1 }
    return end > first ? Job(entry: entry, chunks: first..<end, priority: priority) : nil
  }

  /// Worked out afresh each time from what the readers need now, so nothing queued for an old spot is left to run.
  private func nextJob() -> Job? {
    let waiting = readers.values.filter { $0.waiting != nil }.sorted { $0.serial > $1.serial }
    if let spot {
      for reader in waiting where reader.brief && reader.entry === spot.entry {
        let left = (reader.last ?? reader.chunk) - reader.chunk + 1
        if let job = job(reader.entry, from: reader.chunk, run: min(Self.demandRun, left), .demand) { return job }
      }
      let runway = spot.start..<max(spot.start, min(spot.runway, spot.entry.chunkCount ?? Int.max))
      if !runway.allSatisfy(spot.entry.have.contains) {
        guard let chunk = runway.first(where: { isFree(spot.entry, $0) }) else { return nil }
        let left = runway.upperBound - chunk
        return job(spot.entry, from: chunk, run: spot.seek != nil ? min(Self.seekRun, left) : left, .demand)
      }
    }
    let running = Dictionary(grouping: transfers.values, by: \.job.priority).mapValues(\.count)
    if running[.demand, default: 0] < 4 {
      for reader in waiting {
        if let job = job(reader.entry, from: reader.chunk, run: Self.demandRun, .demand) { return job }
      }
    }
    if let spot, running[.ahead, default: 0] < 2, let job = nextAhead(spot) { return job }
    return transfers.isEmpty && waiting.isEmpty ? nextPrefetch() : nil
  }

  private func nextAhead(_ spot: Spot) -> Job? {
    let aheadBytes = diskIsShort ? Self.shortDiskAheadBytes : Self.aheadBytes
    let count = spot.entry.chunkCount ?? 0
    let end = min(spot.position + 1 + aheadBytes / Self.chunkSize, count)
    if spot.start < end, let chunk = (spot.start..<end).first(where: { isFree(spot.entry, $0) }) {
      return job(spot.entry, from: chunk, run: min(Self.aheadRun, end - chunk), .ahead)
    }
    // Loaded to its end: then what was skipped, so going back needs no connection either.
    guard end == count, count * Self.chunkSize <= aheadBytes,
          let chunk = (0..<min(spot.start, count)).first(where: { isFree(spot.entry, $0) }) else { return nil }
    return job(spot.entry, from: chunk, run: min(Self.aheadRun, spot.start - chunk), .ahead)
  }

  private func nextPrefetch() -> Job? {
    while let entry = prefetching.first {
      let limit = min(entry.prefetchChunks, entry.chunkCount ?? entry.prefetchChunks)
      if let chunk = (0..<limit).first(where: { isFree(entry, $0) }) {
        return job(entry, from: chunk, run: min(Self.aheadRun, limit - chunk), .prefetch)
      }
      // A file whose index sits at the end (not "fast start") needs its tail before the first frame.
      if let count = entry.chunkCount, count > limit + 2, let tail = job(entry, from: count - 2, run: 2, .prefetch) {
        return tail
      }
      stopPrefetch(entry)
    }
    return nil
  }

  private func stopPrefetch(_ entry: Entry) {
    entry.prefetchChunks = 0
    prefetching.removeAll { $0 === entry }
  }

  private func pump() {
    // Nobody reads at the spot any more, but someone waits elsewhere. The same film waits a moment: between the pieces
    // it asks for after a seek back, its reader from before the seek is still there.
    if let spot, !isRead(spot),
       let reader = readers.values.filter({
         $0.waiting != nil && ($0.entry !== spot.entry || spot.readAt.timeIntervalSinceNow < -1)
       }).max(by: { $0.serial < $1.serial }) {
      jump(reader)
    }
    while let job = nextJob() { start(job) }
  }

  /// Moves the spot to `reader` and gives it the link: everything else stops, unless it is about to reach it or fetches
  /// what comes right after.
  private func jump(_ reader: Reader) {
    let start = reader.chunk
    var position = start
    // Back to the keyframe, from the target the player asked for first.
    if let spot, seeking, spot.seek == seeks, spot.entry === reader.entry, isJustBefore(reader, spot) {
      position = spot.position
    }
    let here = Spot(reader, position: position, seek: seeking ? seeks : nil)
    spot = here
    let runway = start..<here.runway
    let pieces = readers.values.filter { $0.brief && $0.waiting != nil }.map(\.chunk)
    for transfer in transfers.values {
      let arriving = min(transfer.offset / Self.chunkSize, transfer.job.chunks.upperBound)
      let left = arriving..<transfer.job.chunks.upperBound
      let isNext = left.overlaps(runway) && arriving >= start - 2
      let isPiece = left.count <= Self.demandRun && pieces.contains(where: left.contains)
      if transfer.job.entry === reader.entry, isNext || isPiece { continue }
      abandon(transfer)
    }
  }

  private func abandon(_ transfer: Transfer) {
    transfers[transfer.task.taskIdentifier] = nil
    transfer.job.entry.busy.subtract(transfer.job.chunks)
    transfer.task.cancel()
  }

  private func isRead(_ spot: Spot) -> Bool {
    readers.values.contains { spot.holds($0.entry, $0.chunk) }
  }

  /// A newer reader somewhere else is at a new spot, unless it only picks up a cached piece. Once the player has sought
  /// in a file only its next seek moves the spot: AVPlayer also goes back to fill the gap it left before the seek, with
  /// requests that look the same. Until the seek lands it can still turn out to start earlier, at a keyframe; the gap
  /// differs in that it carries on from bytes already here.
  private func isJump(_ reader: Reader) -> Bool {
    guard let spot else { return true }
    guard reader.serial > spot.serial, reader.waiting != nil || reader.sent >= 2 else { return false }
    guard reader.entry === spot.entry, spot.seek != nil else { return true }
    guard seeking else { return false }
    let isGap = reader.chunk > 0 && !isFree(reader.entry, reader.chunk - 1)
    return spot.seek != seeks || isJustBefore(reader, spot) || !reader.brief && !isGap
  }

  private func isJustBefore(_ reader: Reader, _ spot: Spot) -> Bool {
    (reader.chunk...reader.chunk + Self.near).contains(spot.start)
  }

  private func follow(_ reader: Reader) {
    if var here = spot, here.holds(reader.entry, reader.chunk) {
      here.position = max(here.position, reader.chunk)
      if seeking, here.seek == seeks { here.extendRunway() }
      here.serial = max(here.serial, reader.serial)
      here.readAt = Date()
      spot = here
    } else if isJump(reader) {
      jump(reader)
    }
    pump()
  }

  private func start(_ job: Job) {
    job.entry.busy.formUnion(job.chunks)
    let offset = job.chunks.lowerBound * Self.chunkSize
    var request = URLRequest(url: job.entry.upstream)
    request.setValue("bytes=\(offset)-\(job.chunks.upperBound * Self.chunkSize - 1)", forHTTPHeaderField: "Range")
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    if job.priority != .prefetch { request.timeoutInterval = Self.requestTimeout }
    let task = session.dataTask(with: request)
    task.priority = job.priority == .prefetch ? URLSessionTask.lowPriority : URLSessionTask.highPriority
    transfers[task.taskIdentifier] = Transfer(job: job, task: task)
    task.resume()
  }

  private func finish(_ transfer: Transfer, completed: Bool) {
    let entry = transfer.job.entry
    let chunks = transfer.job.chunks.clamped(to: 0..<(entry.chunkCount ?? Int.max))
    entry.busy.subtract(transfer.job.chunks)
    if completed, chunks.allSatisfy(entry.have.contains) {
      evictIfNeeded()
    } else if transfer.task.originalRequest?.url == entry.upstream {
      failed(entry, transfer)
    }
    pump()
  }

  /// Asks JS for a fresh link, for a file someone plays.
  private func renew(_ entry: Entry) {
    guard entry.renewAskedAt.timeIntervalSinceNow < -Self.renewEvery else { return }
    entry.renewAskedAt = Date()
    onRenew?(entry.key)
  }

  private func isWanted(_ entry: Entry) -> Bool {
    spot?.entry === entry || readers.values.contains { $0.entry === entry }
  }

  /// A dropped connection is tried again, at once and then ever more slowly, while the player keeps waiting: cutting it
  /// off instead makes AVPlayer stop asking for 30 s. An expired link waits for a fresh one, and so does one that keeps
  /// dropping: the phone may have changed networks. Only a fresh link refused too, or too long without an answer, ends
  /// the wait.
  private func failed(_ entry: Entry, _ transfer: Transfer) {
    let since = entry.failingSince ?? Date()
    let isFresh = entry.renewedAt.timeIntervalSinceNow > -Self.giveUpAfter
    let hopeless = transfer.rejected || transfer.refused && (isFresh || !isWanted(entry))
    let patience = transfer.refused ? Self.giveUpRefusedAfter : Self.giveUpAfter
    if !hopeless, since.timeIntervalSinceNow > -patience {
      entry.failingSince = since
      entry.failures += 1
      if transfer.refused || entry.failures >= 3, isWanted(entry) { renew(entry) }
      let delay = transfer.refused ? 2
        : entry.failures == 1 ? 0 : min(2, 0.125 * pow(2, Double(entry.failures - 1)))
      entry.retryAt = Date().addingTimeInterval(delay)
      queue.asyncAfter(deadline: .now() + delay + 0.01) { self.pump() }
      return
    }
    forgetFailures(entry)
    stopPrefetch(entry)
    if spot?.entry === entry { spot = nil }
    let waiting = readers.values.compactMap { reader -> ((Bool) -> Void)? in
      guard reader.entry === entry, let done = reader.waiting else { return nil }
      reader.waiting = nil
      return done
    }
    for done in waiting { done(false) }
    if !waiting.isEmpty, let url = URL(string: Self.address(entry, port: port)) { onFailure?(url) }
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let transfer = transfers[dataTask.taskIdentifier], let http = response as? HTTPURLResponse else {
      return completionHandler(.cancel)
    }
    let entry = transfer.job.entry
    let reject = {
      transfer.rejected = true
      completionHandler(.cancel)
    }
    switch http.statusCode {
    case 206:
      let range = http.value(forHTTPHeaderField: "Content-Range") ?? ""
      if let total = range.split(separator: "/").last.flatMap({ Int($0) }).flatMap(Self.saneSize) {
        // A different size means the file was replaced: what was cached is from the old one.
        if let size = entry.size, size != total { replaced(entry) }
        entry.size = total
      }
      guard let size = entry.size,
            let start = range.split(separator: " ").last?.split(separator: "-").first.flatMap({ Int($0) }),
            start >= 0, start < size
      else { return reject() }
      transfer.begin = start
    case 200:
      transfer.begin = 0
      if let size = Self.saneSize(Int(http.expectedContentLength)) { entry.size = size }
    default:
      transfer.refused = [401, 403, 404, 410].contains(http.statusCode)
      transfer.rejected = !transfer.refused && !Self.mayPass(http.statusCode)
      return completionHandler(.cancel)
    }
    if let type = http.value(forHTTPHeaderField: "Content-Type") { entry.contentType = type }
    transfer.offset = transfer.begin
    transfer.ok = entry.size != nil
    if transfer.ok { completionHandler(.allow) } else { reject() }
  }

  /// An answer worth asking again for: the server or a relay on the way is busy or down for now.
  private static func mayPass(_ status: Int) -> Bool {
    status >= 500 || [408, 425, 429].contains(status)
  }

  /// Bytes are stored as they arrive and each finished chunk is handed to whoever waits for it, so playback never
  /// waits for a whole request.
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let transfer = transfers[dataTask.taskIdentifier], transfer.ok, let size = transfer.job.entry.size else { return }
    let entry = transfer.job.entry
    guard write(data, at: transfer.offset, to: entry) else {
      transfer.ok = false
      transfer.rejected = true
      return dataTask.cancel()
    }
    let from = transfer.offset
    transfer.offset += data.count
    var index = from / Self.chunkSize
    while index * Self.chunkSize < transfer.offset {
      let chunkStart = index * Self.chunkSize
      if chunkStart >= transfer.begin, min(chunkStart + Self.chunkSize, size) <= transfer.offset,
         entry.have.insert(index).inserted {
        saveSoon(entry)
        entry.failures = 0
        if entry.failingSince != nil, let url = URL(string: Self.address(entry, port: port)) { onRecovery?(url) }
        entry.failingSince = nil
        for reader in readers.values where reader.entry === entry && reader.chunk == index {
          let done = reader.waiting
          reader.waiting = nil
          done?(true)
        }
      }
      index += 1
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let transfer = transfers.removeValue(forKey: task.taskIdentifier) else { return }
    finish(transfer, completed: error == nil && transfer.ok)
  }

  private func whenAvailable(_ reader: Reader, _ chunk: Int, _ done: @escaping (Bool) -> Void) {
    reader.chunk = chunk
    if reader.entry.have.contains(chunk) {
      done(true)
    } else {
      reader.waiting = done
      follow(reader)
    }
  }

  // MARK: - Loopback HTTP

  private func ensureListener() -> UInt16? {
    if let listener, listener.state != .cancelled, port != 0 {
      if case .failed = listener.state {} else { return port }
    }
    listener?.cancel()
    listener = nil
    for _ in 0..<8 {
      let candidate = port != 0 ? port : UInt16.random(in: 49_152...65_000)
      let parameters = NWParameters.tcp
      parameters.allowLocalEndpointReuse = true
      guard let nwPort = NWEndpoint.Port(rawValue: candidate) else { continue }
      // Only this device can connect: the listener is bound to 127.0.0.1, not every interface.
      parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: nwPort)
      guard let created = try? NWListener(using: parameters) else {
        port = 0
        continue
      }
      created.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
      created.stateUpdateHandler = { [weak self, weak created] state in
        guard case .failed(let error) = state else { return }
        created?.cancel()
        guard let self, self.listener === created else { return }
        self.listener = nil
        if case .posix(.EADDRINUSE) = error { self.port = 0 }
      }
      created.start(queue: queue)
      listener = created
      port = candidate
      return candidate
    }
    return nil
  }

  private func accept(_ connection: NWConnection) {
    connection.start(queue: queue)
    receiveHeader(connection, buffer: Data())
  }

  private func receiveHeader(_ connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, complete, error in
      guard let self else { return }
      var buffer = buffer
      if let data { buffer.append(data) }
      if let end = buffer.range(of: Data("\r\n\r\n".utf8)) {
        self.respond(connection, header: String(bytes: buffer[..<end.lowerBound], encoding: .utf8) ?? "")
      } else if complete || error != nil || buffer.count > 65_536 {
        connection.cancel()
      } else {
        self.receiveHeader(connection, buffer: buffer)
      }
    }
  }

  private func respond(_ connection: NWConnection, header: String) {
    let lines = header.components(separatedBy: "\r\n")
    let parts = lines.first?.split(separator: " ") ?? []
    guard parts.count >= 2, parts[0] == "GET" || parts[0] == "HEAD",
          let id = Self.id(inPath: String(parts[1])),
          let entry = entries[id] else {
      reply(connection, status: "404 Not Found", headers: [:])
      return
    }
    let rangeLine = lines.dropFirst().first { $0.lowercased().hasPrefix("range:") }
    let range = rangeLine.flatMap(Self.parseRange)
    entry.lastUsed = Date()
    if !entry.local { saveSoon(entry) }
    lastSerial += 1
    let reader = Reader(entry: entry, serial: lastSerial, chunk: (range?.start ?? 0) / Self.chunkSize,
                        last: range?.end.map { $0 / Self.chunkSize })
    readers[reader.serial] = reader
    connection.stateUpdateHandler = { [weak self] state in
      switch state {
      case .failed, .cancelled:
        reader.waiting = nil
        self?.readers[reader.serial] = nil
        self?.pump()
      default: break
      }
    }
    cancelOnHangUp(connection)
    let begin = { [weak self] in
      guard let self, let size = entry.size else { return connection.cancel() }
      var start = range?.start ?? 0
      var end = min(range?.end ?? size - 1, size - 1)
      if let suffix = range?.suffix {
        start = max(0, size - suffix)
        end = size - 1
      }
      guard start < size, start <= end else {
        self.reply(connection, status: "416 Range Not Satisfiable", headers: ["Content-Range": "bytes */\(size)"])
        return
      }
      var headers = [
        "Content-Type": entry.contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": "\(end - start + 1)",
        "Cache-Control": "no-store",
        "Connection": "close",
      ]
      if range != nil { headers["Content-Range"] = "bytes \(start)-\(end)/\(size)" }
      let head = Self.head(status: range != nil ? "206 Partial Content" : "200 OK", headers: headers)
      connection.send(content: head, completion: .contentProcessed { error in
        guard error == nil, parts[0] == "GET" else { return connection.cancel() }
        self.sendBody(connection, reader: reader, position: start, end: end)
      })
    }
    if entry.size != nil, range?.suffix == nil {
      begin()
    } else {
      whenAvailable(reader, reader.chunk) { ok in ok ? begin() : connection.cancel() }
    }
  }

  /// A player that seeks hangs up while its old request still waits for bytes; only a pending receive tells.
  private func cancelOnHangUp(_ connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] _, _, complete, error in
      if complete || error != nil { connection.cancel() } else { self?.cancelOnHangUp(connection) }
    }
  }

  private func sendBody(_ connection: NWConnection, reader: Reader, position: Int, end: Int) {
    let entry = reader.entry
    let chunk = position / Self.chunkSize
    whenAvailable(reader, chunk) { [weak self] ok in
      guard let self else { return }
      guard ok, let size = entry.size else { return connection.cancel() }
      let stop = min(end + 1, (chunk + 1) * Self.chunkSize, size)
      guard let data = self.read(entry, offset: position, length: stop - position), !data.isEmpty else {
        return connection.cancel()
      }
      entry.lastUsed = Date()
      self.follow(reader)
      reader.sent += 1
      let next = position + data.count
      connection.send(content: data, completion: .contentProcessed { error in
        if error != nil { return connection.cancel() }
        if next > end {
          connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
            connection.cancel()
          })
        } else {
          self.sendBody(connection, reader: reader, position: next, end: end)
        }
      })
    }
  }

  private func reply(_ connection: NWConnection, status: String, headers: [String: String]) {
    var all = headers
    all["Content-Length"] = "0"
    all["Connection"] = "close"
    connection.send(content: Self.head(status: status, headers: all), completion: .contentProcessed { _ in
      connection.cancel()
    })
  }

  private static func head(status: String, headers: [String: String]) -> Data {
    let lines = headers.map { "\($0.key): \($0.value)" }.joined(separator: "\r\n")
    return Data("HTTP/1.1 \(status)\r\n\(lines)\r\n\r\n".utf8)
  }

  /// A file size from the server, or nil when it is not one a real file could have (it feeds chunk arithmetic).
  private static func saneSize(_ bytes: Int) -> Int? {
    bytes > 0 && bytes <= 64 << 30 ? bytes : nil
  }

  private struct ByteRange {
    var start: Int?
    var end: Int?
    var suffix: Int?
  }

  private static func parseRange(_ line: String) -> ByteRange? {
    guard let spec = line.split(separator: "=", maxSplits: 1).last?.split(separator: ",").first else { return nil }
    let bounds = spec.trimmingCharacters(in: .whitespaces).split(separator: "-", omittingEmptySubsequences: false)
    guard bounds.count == 2 else { return nil }
    if bounds[0].isEmpty, let suffix = Int(bounds[1]) { return ByteRange(suffix: suffix) }
    guard let start = Int(bounds[0]) else { return nil }
    return ByteRange(start: start, end: Int(bounds[1]))
  }
}
