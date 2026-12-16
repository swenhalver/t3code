import Foundation
import Network
import UIKit
import UniformTypeIdentifiers

/// A loopback HTTP server that the Shuttle player's WebView streams videos and audio through. WebKit's media loader
/// asks for bytes a little at a time, and over T3 Connect or cellular every request waits a round trip, so even a
/// small file stalls. The proxy answers WebKit's range requests from a bounded on-disk cache that it keeps filled
/// well ahead of the playhead with larger, parallel upstream requests, and it can fetch the start of a file before
/// it is played. Bytes WebKit is waiting for come first, then read-ahead, then background prefetch (one at a time).
/// It also serves files on this device (drafts not sent yet), which the WebView cannot read from its http page.
final class T3MediaProxy: NSObject, URLSessionDataDelegate {
  static let shared = T3MediaProxy()

  private static let chunkSize = 256 * 1024
  private static let demandRun = 2
  private static let aheadRun = 8
  private static let queuedAheadRuns = 4
  private static let cacheBudget = 512 * 1024 * 1024
  private static let aheadBytes = 32 * 1024 * 1024

  private enum Priority: Int { case demand = 0, ahead = 1, prefetch = 2 }

  private struct Job {
    let entry: Entry
    let first: Int
    let count: Int
    var priority: Priority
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
    var waiters: [Int: [(Bool) -> Void]] = [:]
    var file: FileHandle?
    var lastUsed = Date()
    var serving = 0
    var playhead: Int?
    var prefetchChunks = 0
    var failures = 0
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

  private final class Transfer {
    let job: Job
    let task: URLSessionDataTask
    var begin: Int
    var offset: Int
    var ok = false
    /// The server's answer was refused (an error status or a size or range that makes no sense).
    var rejected = false

    init(job: Job, task: URLSessionDataTask) {
      self.job = job
      self.task = task
      begin = job.first * T3MediaProxy.chunkSize
      offset = begin
    }
  }

  private let queue = DispatchQueue(label: "t3.media-proxy")
  private var transfers: [Int: Transfer] = [:]
  private var listener: NWListener?
  private var port: UInt16 = 0
  private var entries: [String: Entry] = [:]
  private var idsByKey: [String: String] = [:]
  private var jobs: [Job] = []
  private var running: [Priority: Int] = [:]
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

  override private init() {
    directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("t3-media", isDirectory: true)
    super.init()
    try? FileManager.default.removeItem(at: directory)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil
    ) { [weak self] _ in
      self?.queue.async { _ = self?.ensureListener() }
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
      let ext = target.pathExtension.isEmpty ? "" : ".\(target.pathExtension)"
      return "http://127.0.0.1:\(port)/m/\(entry.id)\(ext)"
    }
  }

  /// Quietly fetches the first `bytes` of a file so pressing play starts at once.
  func prefetch(key: String, upstream: String, bytes: Int) {
    guard let target = URL(string: upstream), ["http", "https"].contains(target.scheme?.lowercased() ?? "") else {
      return
    }
    queue.async {
      let entry = self.entry(key: key, upstream: target)
      entry.prefetchChunks = max(entry.prefetchChunks, (bytes + Self.chunkSize - 1) / Self.chunkSize)
      self.queuePrefetch(entry)
      self.pump()
    }
  }

  func cancelPrefetch(key: String) {
    queue.async {
      guard let id = self.idsByKey[key], let entry = self.entries[id] else { return }
      entry.prefetchChunks = 0
      self.dropJobs { $0.entry === entry && $0.priority == .prefetch }
    }
  }

  // MARK: - Entries and cache

  private func entry(key: String, upstream: URL) -> Entry {
    if let id = idsByKey[key], let existing = entries[id] {
      existing.upstream = upstream
      existing.failures = 0
      existing.lastUsed = Date()
      return existing
    }
    let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let created = Entry(id: id, key: key, upstream: upstream, path: directory.appendingPathComponent(id))
    entries[id] = created
    idsByKey[key] = id
    return created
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

  private func write(_ data: Data, at offset: Int, to entry: Entry) -> Bool {
    if entry.file == nil {
      FileManager.default.createFile(atPath: entry.path.path, contents: nil)
      entry.file = try? FileHandle(forUpdating: entry.path)
    }
    guard let file = entry.file else { return false }
    do {
      try file.seek(toOffset: UInt64(offset))
      try file.write(contentsOf: data)
      return true
    } catch {
      return false
    }
  }

  private func read(_ entry: Entry, offset: Int, length: Int) -> Data? {
    guard let file = entry.file else { return nil }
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
    guard total > Self.cacheBudget else { return }
    for entry in cached.sorted(by: { $0.lastUsed < $1.lastUsed }) where entry.serving == 0 {
      total -= entry.have.count * Self.chunkSize
      entry.have.removeAll()
      try? entry.file?.close()
      entry.file = nil
      try? FileManager.default.removeItem(at: entry.path)
      if total <= Self.cacheBudget { return }
    }
  }

  // MARK: - Upstream scheduling

  private func isPending(_ entry: Entry, _ chunk: Int) -> Bool {
    entry.have.contains(chunk) || entry.busy.contains(chunk)
  }

  /// Queues a run of missing chunks from `first` (stops at the first present or queued one).
  private func enqueue(_ entry: Entry, from first: Int, run: Int, priority: Priority) {
    var count = 0
    let limit = entry.chunkCount ?? Int.max
    while count < run, first + count < limit, !isPending(entry, first + count) { count += 1 }
    guard count > 0 else { return }
    for index in first..<(first + count) { entry.busy.insert(index) }
    jobs.append(Job(entry: entry, first: first, count: count, priority: priority))
  }

  private func dropJobs(where matches: (Job) -> Bool) {
    for job in jobs where matches(job) {
      for index in job.first..<(job.first + job.count) { job.entry.busy.remove(index) }
    }
    jobs.removeAll(where: matches)
  }

  /// Bytes WebKit is waiting for: fetched before everything else. A seek also drops read-ahead for the old spot.
  private func demand(_ entry: Entry, _ chunk: Int) {
    let window = chunk..<(chunk + Self.aheadBytes / Self.chunkSize)
    dropJobs { $0.entry === entry && $0.priority == .ahead && !window.contains($0.first) }
    for transfer in transfers.values where transfer.job.entry === entry && transfer.job.priority == .ahead {
      let run = transfer.job.first..<(transfer.job.first + transfer.job.count)
      if !run.contains(chunk), !window.contains(transfer.job.first) { transfer.task.cancel() }
    }
    if let index = jobs.firstIndex(where: { $0.entry === entry && $0.first <= chunk && chunk < $0.first + $0.count }) {
      jobs[index].priority = .demand
    } else if !entry.busy.contains(chunk) {
      enqueue(entry, from: chunk, run: Self.demandRun, priority: .demand)
    }
    pump()
  }

  private func readAhead(_ entry: Entry) {
    guard let playhead = entry.playhead, let count = entry.chunkCount else { return }
    let limit = min(count, playhead + 1 + Self.aheadBytes / Self.chunkSize)
    var queued = jobs.filter { $0.entry === entry && $0.priority == .ahead }.count
    var chunk = playhead + 1
    while chunk < limit, queued < Self.queuedAheadRuns {
      if isPending(entry, chunk) {
        chunk += 1
        continue
      }
      enqueue(entry, from: chunk, run: Self.aheadRun, priority: .ahead)
      queued += 1
      chunk += Self.aheadRun
    }
    pump()
  }

  private func queuePrefetch(_ entry: Entry) {
    let limit = min(entry.prefetchChunks, entry.chunkCount ?? entry.prefetchChunks)
    var chunk = 0
    while chunk < limit {
      if isPending(entry, chunk) {
        chunk += 1
        continue
      }
      enqueue(entry, from: chunk, run: min(Self.aheadRun, limit - chunk), priority: .prefetch)
      chunk += Self.aheadRun
    }
    // A file whose index sits at the end (not "fast start") needs its tail before the first frame.
    if entry.prefetchChunks > 0, let count = entry.chunkCount, count > limit + 2 {
      enqueue(entry, from: count - 2, run: 2, priority: .prefetch)
    }
  }

  /// Waited-for bytes get their own connections; read-ahead uses two; background prefetch runs alone, one request at a
  /// time, only while nothing else needs the network.
  private func canStart(_ priority: Priority) -> Bool {
    switch priority {
    case .demand: return running[.demand, default: 0] < 4
    case .ahead: return running[.ahead, default: 0] < 2
    case .prefetch:
      return running.values.reduce(0, +) == 0 && !jobs.contains { $0.priority != .prefetch }
    }
  }

  private func pump() {
    while let index = jobs.indices
      .sorted(by: { (jobs[$0].priority.rawValue, $0) < (jobs[$1].priority.rawValue, $1) })
      .first(where: { canStart(jobs[$0].priority) }) {
      start(jobs.remove(at: index))
    }
  }

  private func start(_ job: Job) {
    running[job.priority, default: 0] += 1
    let offset = job.first * Self.chunkSize
    var request = URLRequest(url: job.entry.upstream)
    request.setValue("bytes=\(offset)-\(offset + job.count * Self.chunkSize - 1)", forHTTPHeaderField: "Range")
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    let task = session.dataTask(with: request)
    task.priority = job.priority == .prefetch ? URLSessionTask.lowPriority : URLSessionTask.highPriority
    transfers[task.taskIdentifier] = Transfer(job: job, task: task)
    task.resume()
  }

  /// `counts`: false for a request the proxy cancelled itself (a seek), which is no sign of a failing upstream.
  private func finish(_ transfer: Transfer, completed: Bool, counts: Bool) {
    let job = transfer.job
    running[job.priority, default: 1] -= 1
    let entry = job.entry
    let run = job.first..<(job.first + job.count)
    for index in run { entry.busy.remove(index) }
    let missing = run.filter { !entry.have.contains($0) && $0 < (entry.chunkCount ?? Int.max) }
    if completed, missing.isEmpty {
      entry.failures = 0
    } else if counts {
      entry.failures += 1
    }
    for index in missing {
      guard let waiters = entry.waiters[index], !waiters.isEmpty else { continue }
      if entry.failures < 3 {
        // A dropped request is fetched again while WebKit still waits for it.
        demand(entry, index)
      } else {
        entry.waiters[index] = nil
        for waiter in waiters { waiter(false) }
      }
    }
    if completed {
      if entry.prefetchChunks > 0 { queuePrefetch(entry) }
      readAhead(entry)
      evictIfNeeded()
    }
    pump()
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
        if let size = entry.size, size != total { entry.have.removeAll() }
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
      return reject()
    }
    if let type = http.value(forHTTPHeaderField: "Content-Type") { entry.contentType = type }
    transfer.offset = transfer.begin
    transfer.ok = entry.size != nil
    if transfer.ok { completionHandler(.allow) } else { reject() }
  }

  /// Bytes are stored as they arrive and each finished chunk is handed to whoever waits for it, so playback never
  /// waits for a whole request.
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let transfer = transfers[dataTask.taskIdentifier], transfer.ok, let size = transfer.job.entry.size else { return }
    let entry = transfer.job.entry
    guard write(data, at: transfer.offset, to: entry) else {
      transfer.ok = false
      return dataTask.cancel()
    }
    let from = transfer.offset
    transfer.offset += data.count
    var index = from / Self.chunkSize
    while index * Self.chunkSize < transfer.offset {
      let chunkStart = index * Self.chunkSize
      if chunkStart >= transfer.begin, min(chunkStart + Self.chunkSize, size) <= transfer.offset,
         entry.have.insert(index).inserted {
        for waiter in entry.waiters.removeValue(forKey: index) ?? [] { waiter(true) }
      }
      index += 1
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let transfer = transfers.removeValue(forKey: task.taskIdentifier) else { return }
    let cancelled = (error as? URLError)?.code == .cancelled
    finish(transfer, completed: error == nil && transfer.ok, counts: !cancelled || transfer.rejected)
  }

  private func whenAvailable(_ entry: Entry, _ chunk: Int, _ done: @escaping (Bool) -> Void) {
    if entry.have.contains(chunk) {
      done(true)
      return
    }
    entry.waiters[chunk, default: []].append(done)
    demand(entry, chunk)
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
        guard case .failed = state else { return }
        created?.cancel()
        if self?.listener === created { self?.listener = nil }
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
          parts[1].hasPrefix("/m/"),
          let id = parts[1].dropFirst(3).split(separator: ".").first.map(String.init),
          let entry = entries[id] else {
      reply(connection, status: "404 Not Found", headers: [:])
      return
    }
    let rangeLine = lines.dropFirst().first { $0.lowercased().hasPrefix("range:") }
    let range = rangeLine.flatMap(Self.parseRange)
    entry.serving += 1
    entry.lastUsed = Date()
    var finished = false
    let finish = { [weak self] in
      guard !finished else { return }
      finished = true
      entry.serving -= 1
      self?.readAhead(entry)
    }
    connection.stateUpdateHandler = { state in
      switch state {
      case .failed, .cancelled: finish()
      default: break
      }
    }
    let firstChunk = (range?.start ?? 0) / Self.chunkSize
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
        self.sendBody(connection, entry: entry, position: start, end: end)
      })
    }
    if entry.size != nil, range?.suffix == nil {
      begin()
    } else {
      whenAvailable(entry, firstChunk) { ok in ok ? begin() : connection.cancel() }
    }
  }

  private func sendBody(_ connection: NWConnection, entry: Entry, position: Int, end: Int) {
    let chunk = position / Self.chunkSize
    whenAvailable(entry, chunk) { [weak self] ok in
      guard let self else { return }
      guard ok, let size = entry.size else { return connection.cancel() }
      let stop = min(end + 1, (chunk + 1) * Self.chunkSize, size)
      guard let data = self.read(entry, offset: position, length: stop - position), !data.isEmpty else {
        return connection.cancel()
      }
      entry.playhead = chunk
      entry.lastUsed = Date()
      self.readAhead(entry)
      let next = position + data.count
      connection.send(content: data, completion: .contentProcessed { error in
        if error != nil { return connection.cancel() }
        if next > end {
          connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
            connection.cancel()
          })
        } else {
          self.sendBody(connection, entry: entry, position: next, end: end)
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
