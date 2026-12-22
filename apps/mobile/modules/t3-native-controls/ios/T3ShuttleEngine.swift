import AVFoundation
import CoreImage
import ExpoModulesCore
import MediaPlayer
import UIKit
import UniformTypeIdentifiers

/// The T3 Shuttle player's one native player: a single AVPlayer that decodes and plays the film (or audio file) the
/// app is playing, its picture and its sound, wherever it shows. Players on screen (`T3ShuttleVideoView`) attach a layer
/// to it while it plays their item; leaving the screen or the app never reloads or hands it on, so the sound runs on
/// without a gap, like YouTube's mini player. One item at a time: loading another replaces it.
///
/// JS owns the shared audio session's ownership (see shuttleEngine.ts) and the controls; this owns playback, the lock
/// screen's Now Playing and its remote commands. In the background every layer lets go of the player, so iOS keeps the
/// sound playing (a visible AVPlayerLayer would pause it).
@MainActor
final class T3ShuttleEngine: NSObject {
  static let shared = T3ShuttleEngine()

  /// `shuttleEngine` events for JS: the current item's state (see `snapshot`).
  var emit: (([String: Any]) -> Void)?

  struct Item {
    let key: String
    var url: URL
    var title: String
    let kind: String
  }

  /// A seek that lands sooner than this shows no buffering.
  private static let seekGrace: TimeInterval = 0.25
  /// A seek that waited this long for its bytes starts over with a new player item.
  private static let staleSeek: TimeInterval = 8
  /// A player item that breaks is replaced by itself, but not again this soon: then the file is what is broken.
  private static let mendEvery: TimeInterval = 10

  let player = AVPlayer()
  private(set) var item: Item?
  private(set) var inBackground = UIApplication.shared.applicationState == .background
  private var skip: Double = 5
  private var loop = false
  private var dark = false
  private var rate: Float = 1
  private var ended = false
  private var failed = false
  /// The file can no longer be fetched; what is already loaded still plays.
  private var unreachable = false
  /// Where the last jump is headed while its seek runs, so quick skips add up.
  private var seekTarget: Double?
  private var seekStarted = Date()
  private var pendingStart: (t: Double, play: Bool)?
  /// Where the film last was; a broken player item no longer knows.
  private var lastTime = 0.0
  private var mendedAt = Date.distantPast
  private var resumeAfterInterruption = false
  private var generation = 0
  private var playerObservation: NSKeyValueObservation?
  private var itemObservations: [NSKeyValueObservation] = []
  private var endObservers: [NSObjectProtocol] = []
  private var timeObserver: Any?
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private let surfaces = NSHashTable<T3ShuttleVideoView>.weakObjects()

  override private init() {
    super.init()
    player.actionAtItemEnd = .pause
    #if targetEnvironment(simulator)
    // A Simulator's sound comes out of the developer's Mac.
    player.isMuted = true
    #endif
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    playerObservation = player.observe(\.timeControlStatus, options: [.new]) { _, _ in
      DispatchQueue.main.async { MainActor.assumeIsolated { T3ShuttleEngine.shared.changed() } }
    }
    T3MediaProxy.shared.onFailure = { url in
      DispatchQueue.main.async { MainActor.assumeIsolated { T3ShuttleEngine.shared.lost(url) } }
    }
    T3MediaProxy.shared.onRecovery = { url in
      DispatchQueue.main.async { MainActor.assumeIsolated { T3ShuttleEngine.shared.recovered(url) } }
    }
    T3MediaProxy.shared.onReplaced = { url in
      DispatchQueue.main.async { MainActor.assumeIsolated { T3ShuttleEngine.shared.replaced(url) } }
    }
    timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { _ in
      MainActor.assumeIsolated { T3ShuttleEngine.shared.tick() }
    }
  }

  // MARK: - JS API

  /// Loads `key` (a no-op for the item already loaded, which only takes the new settings), from `t` at `rate`.
  func load(key: String, info: [String: Any]) {
    let title = info["title"] as? String ?? ""
    if let current = item, current.key == key, !failed {
      item?.title = title
      apply(info)
      if info["play"] as? Bool == true { play() }
      return
    }
    guard let text = info["url"] as? String, let url = URL(string: text) else { return }
    close()
    item = Item(key: key, url: url, title: title, kind: info["kind"] as? String ?? "video")
    rate = Float(max(0.25, min(16, info["rate"] as? Double ?? 1)))
    loop = false
    dark = false
    apply(info)
    pendingStart = (max(0, info["t"] as? Double ?? 0), info["play"] as? Bool == true)
    lastTime = pendingStart?.t ?? 0
    open(url)
    #if !targetEnvironment(simulator)
    player.isMuted = false
    #endif
    registerCommands()
    for surface in surfaces.allObjects { surface.engineChanged() }
    changed()
  }

  /// Starts over with a new player item where the film was: the old one cannot play on.
  private func reopen(play: Bool) {
    guard let item else { return }
    let url = T3MediaProxy.shared.current(item.url)
    self.item?.url = url
    failed = false
    unreachable = false
    ended = false
    let t = seekTarget ?? lastTime
    seekTarget = t
    seekStarted = Date()
    pendingStart = (t, play)
    open(url)
    changed()
  }

  /// The file was written again, under a link of its own: `key` carries on with that one.
  func replace(key: String, url: String) {
    guard item?.key == key, let url = URL(string: url) else { return }
    let playing = player.timeControlStatus != .paused || pendingStart?.play == true
    item?.url = url
    reopen(play: playing)
  }

  private func replaced(_ url: URL) {
    guard isCurrent(url) else { return }
    reopen(play: player.timeControlStatus != .paused || pendingStart?.play == true)
  }

  /// The player item broke, as when iOS closed its connections while the app was away.
  private func broke(_ generation: Int, playing: Bool) {
    guard generation == self.generation else { return }
    guard !unreachable, mendedAt.timeIntervalSinceNow < -Self.mendEvery else {
      failed = true
      pendingStart = nil
      player.pause()
      return changed()
    }
    mendedAt = Date()
    wakeAndReopen(play: playing)
  }

  private func wakeAndReopen(play: Bool) {
    let generation = generation
    T3MediaProxy.shared.wake {
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          let engine = T3ShuttleEngine.shared
          guard engine.generation == generation, engine.item != nil else { return }
          engine.reopen(play: play)
        }
      }
    }
  }

  /// By path: the port can have changed since.
  private func isCurrent(_ url: URL) -> Bool { item?.url.path == url.path }

  /// Puts a new player item in the player; `pendingStart` says where it starts and whether it plays.
  private func open(_ url: URL) {
    generation += 1
    let playerItem = AVPlayerItem(asset: AVURLAsset(url: url))
    playerItem.audioTimePitchAlgorithm = .timeDomain
    player.replaceCurrentItem(with: playerItem)
    let generation = generation
    itemObservations = [
      playerItem.observe(\.status, options: [.initial, .new]) { _, _ in
        DispatchQueue.main.async { MainActor.assumeIsolated { T3ShuttleEngine.shared.statusChanged(generation) } }
      },
      playerItem.observe(\.isPlaybackBufferEmpty, options: [.new]) { _, _ in
        DispatchQueue.main.async { MainActor.assumeIsolated { T3ShuttleEngine.shared.changed() } }
      },
    ]
    stopObservingEnd()
    let center = NotificationCenter.default
    endObservers = [
      center.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: playerItem, queue: .main) { _ in
        MainActor.assumeIsolated { T3ShuttleEngine.shared.reachedEnd(generation) }
      },
      center.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: playerItem, queue: .main) { _ in
        MainActor.assumeIsolated { T3ShuttleEngine.shared.broke(generation, playing: true) }
      },
    ]
  }

  private func stopObservingEnd() {
    endObservers.forEach(NotificationCenter.default.removeObserver)
    endObservers = []
  }

  /// The deck's and the now-playing bar's commands for `key` (ignored for any other item).
  func command(key: String, name: String, value: Double) {
    let actions: [String: (T3ShuttleEngine) -> Void] = [
      "play": { $0.play(key: key) },
      "pause": { $0.pause(key: key) },
      "seek": { $0.seek(key: key, to: value) },
      "skip": { $0.skip(key: key, by: value) },
      "rate": { $0.setRate(key: key, value) },
      "mute": { $0.setMuted(key: key, value != 0) },
      "loop": { $0.setLoop(key: key, value != 0) },
      "dark": { $0.setDark(key: key, value != 0) },
      "stop": { $0.stop(key: key) },
    ]
    actions[name]?(self)
  }

  func play(key: String) { if item?.key == key { play() } }
  func pause(key: String) { if item?.key == key { pause() } }

  func seek(key: String, to t: Double) {
    guard item?.key == key else { return }
    seek(to: t)
  }

  /// Jumps by `seconds` from where the last jump is headed (or the playhead): quick taps add up.
  func skip(key: String, by delta: Double) {
    guard item?.key == key else { return }
    seek(to: clock + delta)
  }

  func setRate(key: String, _ value: Double) {
    guard item?.key == key else { return }
    rate = Float(max(0.25, min(16, value)))
    player.defaultRate = rate
    if player.timeControlStatus != .paused { player.rate = rate }
    changed()
  }

  func setMuted(key: String, _ muted: Bool) {
    guard item?.key == key else { return }
    #if !targetEnvironment(simulator)
    player.isMuted = muted
    #endif
    changed()
  }

  func setLoop(key: String, _ on: Bool) {
    guard item?.key == key else { return }
    loop = on
    changed()
  }

  func setDark(key: String, _ on: Bool) {
    guard item?.key == key, dark != on else { return }
    dark = on
    applyDark()
    changed()
  }

  /// The lock screen's skip length (the player's Skip setting).
  func setSkip(_ seconds: Double) {
    guard seconds > 0, seconds != skip else { return }
    skip = seconds
    let center = MPRemoteCommandCenter.shared()
    center.skipForwardCommand.preferredIntervals = [NSNumber(value: skip)]
    center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skip)]
  }

  func stop(key: String) {
    guard item?.key == key else { return }
    close()
    emit?(["key": key, "stopped": true])
  }

  func snapshot() -> [String: Any]? {
    guard let item else { return nil }
    let playerItem = player.currentItem
    let duration = playerItem.map { seconds(of: $0.duration) } ?? 0
    let size = playerItem?.presentationSize ?? .zero
    return [
      "key": item.key,
      "t": failed ? seekTarget ?? lastTime : clock,
      "d": duration,
      "playing": player.timeControlStatus != .paused,
      "buffering": starved,
      "rate": Double(rate),
      "muted": player.isMuted,
      "loop": loop,
      "dark": dark,
      "ended": ended,
      "error": failed,
      "width": Double(size.width),
      "height": Double(size.height),
    ]
  }

  /// Where the film is, or is about to be.
  private var clock: Double {
    seekTarget ?? seconds(of: (ended ? player.currentItem?.duration : nil) ?? player.currentTime())
  }

  /// Out of film to play. `playImmediately` keeps AVPlayer "playing" through a jump to a spot that is not loaded, so
  /// its own status does not tell.
  private var starved: Bool {
    guard player.timeControlStatus != .waitingToPlayAtSpecifiedRate else { return true }
    guard let playerItem = player.currentItem, playerItem.status == .readyToPlay else { return false }
    guard let seekTarget else { return playerItem.isPlaybackBufferEmpty && !ended }
    guard seekStarted.timeIntervalSinceNow < -Self.seekGrace else { return false }
    let target = CMTime(seconds: seekTarget, preferredTimescale: 600)
    return !playerItem.loadedTimeRanges.contains { $0.timeRangeValue.containsTime(target) }
  }

  /// The frame the player's layers show; one a seek is about to show counts, as the clock is already there. Nil while
  /// there is none.
  var frame: T3ShuttleFrame? {
    guard let playerItem = player.currentItem, playerItem.status == .readyToPlay, pendingStart == nil,
          seekTarget == nil || !starved else { return nil }
    return T3ShuttleFrame(
      asset: playerItem.asset,
      time: seekTarget.map { CMTime(seconds: $0, preferredTimescale: 600) } ?? player.currentTime(),
      inverted: playerItem.videoComposition != nil,
      range: .matchSource
    )
  }

  // MARK: - Surfaces

  func attach(_ surface: T3ShuttleVideoView) { surfaces.add(surface) }
  func detach(_ surface: T3ShuttleVideoView) { surfaces.remove(surface) }

  // MARK: - Playback

  private func apply(_ info: [String: Any]) {
    if let value = info["skip"] as? Double { setSkip(value) }
    if let value = info["loop"] as? Bool { loop = value }
    if let value = info["dark"] as? Bool, value != dark {
      dark = value
      applyDark()
    }
    if let value = info["rate"] as? Double, item != nil, pendingStart == nil {
      rate = Float(max(0.25, min(16, value)))
      player.defaultRate = rate
    }
  }

  private func play() {
    guard let playerItem = player.currentItem else { return }
    let session = AVAudioSession.sharedInstance()
    if session.category != .playback {
      try? session.setCategory(.playback, mode: .default, options: [])
    }
    try? session.setActive(true)
    unreachable = false
    if failed || playerItem.status == .failed {
      failed = false
      return wakeAndReopen(play: true)
    }
    T3MediaProxy.shared.wake()
    if pendingStart != nil {
      pendingStart?.play = true
      return
    }
    if ended || seconds(of: player.currentTime()) >= seconds(of: playerItem.duration) - 0.05 {
      ended = false
      player.seek(to: .zero)
    }
    player.defaultRate = rate
    player.playImmediately(atRate: rate)
    changed()
  }

  private func pause() {
    pendingStart?.play = false
    player.pause()
  }

  private func seek(to t: Double) {
    guard let playerItem = player.currentItem else { return }
    let duration = seconds(of: playerItem.duration)
    let target = max(0, duration > 0 ? min(t, duration - 0.05) : t)
    if seekTarget == nil { seekStarted = Date() }
    seekTarget = target
    ended = false
    unreachable = false
    // Still loading: the item starts here once it is ready.
    if pendingStart != nil {
      pendingStart?.t = target
      return changed()
    }
    T3MediaProxy.shared.seek(pending: true)
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.seekGrace + 0.01) {
      MainActor.assumeIsolated { T3ShuttleEngine.shared.changed() }
    }
    let generation = generation
    player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { done in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          let engine = T3ShuttleEngine.shared
          guard engine.generation == generation, done || engine.seekTarget == target else { return }
          if engine.seekTarget == target {
            engine.seekTarget = nil
            T3MediaProxy.shared.seek(pending: false)
          }
          engine.changed()
        }
      }
    }
    changed()
  }

  private func statusChanged(_ generation: Int) {
    guard generation == self.generation, let playerItem = player.currentItem else { return }
    switch playerItem.status {
    case .readyToPlay:
      applyDark()
      if let start = pendingStart {
        pendingStart = nil
        seekTarget = nil
        if start.t > 0.05 { seek(to: start.t) }
        player.defaultRate = rate
        if start.play { play() }
      }
      changed()
    case .failed:
      broke(generation, playing: pendingStart?.play ?? (player.timeControlStatus != .paused))
    default:
      break
    }
  }

  private func lost(_ url: URL) {
    guard isCurrent(url) else { return }
    unreachable = true
    changed()
  }

  /// AVPlayer can come out of a seek that waited long for its bytes with the sound going and the picture still for good,
  /// or only after 30 s. A new player item has neither problem.
  private func recovered(_ url: URL) {
    guard isCurrent(url), pendingStart == nil, let seekTarget,
          seekStarted.timeIntervalSinceNow < -Self.staleSeek else { return }
    lastTime = seekTarget
    reopen(play: player.timeControlStatus != .paused)
  }

  private func reachedEnd(_ generation: Int) {
    guard generation == self.generation else { return }
    if loop {
      player.seek(to: .zero)
      player.playImmediately(atRate: rate)
      return
    }
    ended = true
    changed()
    restOnLastFrame(generation)
  }

  /// There is no frame at a film's very end: a view that joins there, or a switch of Dark mode, would show the last
  /// keyframe instead, seconds older.
  private func restOnLastFrame(_ generation: Int) {
    guard let asset = player.currentItem?.asset, item?.kind == "video" else { return }
    Task { @MainActor in
      guard let last = try? await asset.lastFrame, self.generation == generation, ended else { return }
      await player.seek(to: last, toleranceBefore: .zero, toleranceAfter: .zero)
    }
  }

  /// Dark mode turns the picture's colours over (light scores on black), as the desktop's invert + hue-rotate does.
  private func applyDark() {
    guard let playerItem = player.currentItem, item?.kind == "video" else { return }
    guard dark else {
      playerItem.videoComposition = nil
      return
    }
    let generation = generation
    let asset = playerItem.asset
    Task { @MainActor in
      guard let composition = try? await AVVideoComposition.videoComposition(with: asset, applyingCIFiltersWithHandler: { request in
        request.finish(with: T3ShuttleEngine.inverted(request.sourceImage), context: nil)
      }) else { return }
      let engine = T3ShuttleEngine.shared
      guard engine.generation == generation, engine.dark, engine.player.currentItem === playerItem else { return }
      playerItem.videoComposition = composition
    }
  }

  nonisolated static func inverted(_ image: CIImage) -> CIImage {
    image.applyingFilter("CIColorInvert").applyingFilter("CIHueAdjust", parameters: [kCIInputAngleKey: Float.pi])
  }

  private func close() {
    generation += 1
    itemObservations = []
    stopObservingEnd()
    player.pause()
    player.replaceCurrentItem(with: nil)
    item = nil
    ended = false
    failed = false
    unreachable = false
    if seekTarget != nil { T3MediaProxy.shared.seek(pending: false) }
    seekTarget = nil
    pendingStart = nil
    resumeAfterInterruption = false
    unregisterCommands()
    for surface in surfaces.allObjects { surface.engineChanged() }
  }

  private func tick() {
    guard item != nil, player.timeControlStatus != .paused || seekTarget != nil else { return }
    changed()
  }

  private func changed() {
    if unreachable, !failed, starved || pendingStart != nil {
      failed = true
      pendingStart = nil
      player.pause()
    }
    if !failed, pendingStart == nil, player.currentItem?.status == .readyToPlay {
      lastTime = clock
    }
    guard let body = snapshot() else { return }
    emit?(body)
    updateNowPlaying()
  }

  // MARK: - App state

  @objc private func didEnterBackground() {
    inBackground = true
    for surface in surfaces.allObjects { surface.engineChanged() }
  }

  @objc private func willEnterForeground() {
    inBackground = false
    // What could not be loaded then may load now; Play should not need Retry first.
    if failed { wakeAndReopen(play: false) }
    for surface in surfaces.allObjects { surface.engineChanged() }
  }

  @objc nonisolated private func interrupted(_ notification: Notification) {
    guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
    let resume = AVAudioSession.InterruptionOptions(rawValue: optionsRaw).contains(.shouldResume)
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        let engine = T3ShuttleEngine.shared
        guard engine.item != nil else { return }
        if type == .began {
          engine.resumeAfterInterruption = engine.player.timeControlStatus != .paused
        } else if resume, engine.resumeAfterInterruption {
          engine.resumeAfterInterruption = false
          engine.play()
        }
      }
    }
  }

  // MARK: - Lock screen

  private func registerCommands() {
    guard commandTargets.isEmpty else { return }
    let center = MPRemoteCommandCenter.shared()
    center.skipForwardCommand.preferredIntervals = [NSNumber(value: skip)]
    center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skip)]
    let handlers: [(MPRemoteCommand, @MainActor (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus)] = [
      (center.playCommand, { _ in T3ShuttleEngine.shared.remote { $0.play() } }),
      (center.pauseCommand, { _ in T3ShuttleEngine.shared.remote { $0.pause() } }),
      (center.togglePlayPauseCommand, { _ in
        T3ShuttleEngine.shared.remote { engine in
          if engine.player.timeControlStatus == .paused { engine.play() } else { engine.pause() }
        }
      }),
      (center.skipForwardCommand, { event in
        let by = (event as? MPSkipIntervalCommandEvent)?.interval ?? T3ShuttleEngine.shared.skip
        return T3ShuttleEngine.shared.remote { engine in
          if let key = engine.item?.key { engine.skip(key: key, by: by) }
        }
      }),
      (center.skipBackwardCommand, { event in
        let by = (event as? MPSkipIntervalCommandEvent)?.interval ?? T3ShuttleEngine.shared.skip
        return T3ShuttleEngine.shared.remote { engine in
          if let key = engine.item?.key { engine.skip(key: key, by: -by) }
        }
      }),
      (center.changePlaybackPositionCommand, { event in
        guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
        return T3ShuttleEngine.shared.remote { $0.seek(to: event.positionTime) }
      }),
    ]
    for (command, handler) in handlers {
      command.isEnabled = true
      let target = command.addTarget { event in MainActor.assumeIsolated { handler(event) } }
      commandTargets.append((command, target))
    }
    center.nextTrackCommand.isEnabled = false
    center.previousTrackCommand.isEnabled = false
  }

  private func remote(_ action: (T3ShuttleEngine) -> Void) -> MPRemoteCommandHandlerStatus {
    guard item != nil else { return .noActionableNowPlayingItem }
    action(self)
    return .success
  }

  private func unregisterCommands() {
    for (command, target) in commandTargets {
      command.removeTarget(target)
      command.isEnabled = false
    }
    commandTargets = []
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }

  private func updateNowPlaying() {
    guard let item, let playerItem = player.currentItem else { return }
    let playing = player.timeControlStatus != .paused
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: item.title,
      MPMediaItemPropertyArtist: "T3 Code",
      MPNowPlayingInfoPropertyElapsedPlaybackTime: clock,
      MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(rate) : 0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: Double(rate),
      MPNowPlayingInfoPropertyMediaType: (item.kind == "audio" ? MPNowPlayingInfoMediaType.audio : .video).rawValue,
    ]
    let duration = seconds(of: playerItem.duration)
    if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
  }

  private func seconds(of time: CMTime) -> Double {
    let value = time.seconds
    return value.isFinite ? max(0, value) : 0
  }
}

private extension AVAsset {
  /// A time within the video's last frame.
  var lastFrame: CMTime {
    get async throws {
      guard let track = try await loadTracks(withMediaType: .video).first else { throw CocoaError(.featureUnsupported) }
      return try await track.load(.timeRange).end - CMTime(value: 1, timescale: 600)
    }
  }
}

/// A frame on screen, to be read from the file once more at its full size.
struct T3ShuttleFrame {
  /// A file whose bytes stopped arriving must not keep the button waiting.
  private static let patience: TimeInterval = 10

  let asset: AVAsset
  let time: CMTime
  /// Dark mode. The generator takes the player's composition only for a file on this device, not for a streamed one.
  let inverted: Bool
  /// The player turns an HDR film's own values over, a still those of its SDR picture; the colours differ.
  var range = AVAssetImageGenerator.DynamicRangePolicy.forceSDR

  /// Returns once the picture is on the clipboard, a PNG of the video's full size.
  func copy() async throws {
    let png = try await png()
    let clipboard = UIPasteboard.general
    let before = clipboard.changeCount
    clipboard.setData(png, forPasteboardType: UTType.png.identifier)
    guard clipboard.changeCount != before else { throw CocoaError(.fileWriteUnknown) }
  }

  private func png() async throws -> Data {
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    if inverted { generator.dynamicRangePolicy = range }
    let deadline = Task {
      try await Task.sleep(for: .seconds(Self.patience))
      generator.cancelAllCGImageGeneration()
    }
    defer { deadline.cancel() }
    // While longer sound plays on, a video shows its last frame, but there is none to read there.
    let picture = try await generator.image(at: min(time, asset.lastFrame)).image
    let image = CIImage(cgImage: picture)
    // The video's own colour space keeps its values as they are; Dark mode's are worked out in sRGB, the extended one,
    // as plain sRGB would have an HDR frame dimmed to fit.
    let own = inverted ? nil : picture.colorSpace
    guard let space = own ?? CGColorSpace(name: CGColorSpace.extendedSRGB),
          let png = CIContext().pngRepresentation(
            of: inverted ? T3ShuttleEngine.inverted(image) : image, format: .RGBA8, colorSpace: space
          ) else { throw CocoaError(.fileWriteUnknown) }
    return png
  }
}

/// Where a Shuttle player shows its picture: the engine's player while it plays this view's item (`playerKey`), else
/// a still of the file at `posterTime`. Reports the file's shape and length as soon as they load (`onMetadata`), so the
/// player is laid out before anything plays.
final class T3ShuttleVideoView: ExpoView {
  let onMetadata = EventDispatcher()

  private let playerLayer = AVPlayerLayer()
  private let poster = UIImageView()
  private var readyObservation: NSKeyValueObservation?
  private var posterTask: Task<Void, Never>?
  private var posterImage: CGImage?
  /// The frame in `posterImage`.
  private var posterFrame = CMTime.zero
  private var loadedSource: String?
  private var film: (asset: AVURLAsset, duration: Double)?

  var playerKey = "" { didSet { if playerKey != oldValue { engineChanged() } } }
  var source = "" { didSet { if source != oldValue { loadSource() } } }
  var posterTime = 0.0 { didSet { if posterTime != oldValue { movePoster() } } }
  var inverted = false { didSet { if inverted != oldValue { drawPoster() } } }
  /// Fills the view, cropping the picture (the now-playing card's artwork), instead of fitting it.
  var fill = false {
    didSet {
      playerLayer.videoGravity = fill ? .resizeAspectFill : .resizeAspect
      poster.contentMode = fill ? .scaleAspectFill : .scaleAspectFit
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    isUserInteractionEnabled = false
    backgroundColor = .clear
    poster.contentMode = .scaleAspectFit
    poster.frame = bounds
    poster.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(poster)
    playerLayer.videoGravity = .resizeAspect
    layer.addSublayer(playerLayer)
    readyObservation = playerLayer.observe(\.isReadyForDisplay, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async { MainActor.assumeIsolated { self?.updatePoster() } }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { T3ShuttleEngine.shared.attach(self) } else { T3ShuttleEngine.shared.detach(self) }
    engineChanged()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    playerLayer.frame = bounds
    CATransaction.commit()
  }

  /// The engine loaded, replaced or stopped an item, or the app came or went.
  func engineChanged() {
    let engine = T3ShuttleEngine.shared
    let live = window != nil && !engine.inBackground && !playerKey.isEmpty && engine.item?.key == playerKey
    if live, playerLayer.player !== engine.player { playerLayer.player = engine.player }
    if !live, playerLayer.player != nil { playerLayer.player = nil }
    updatePoster()
  }

  private func updatePoster() {
    poster.isHidden = playerLayer.player != nil && playerLayer.isReadyForDisplay
  }

  private func loadSource() {
    posterTask?.cancel()
    film = nil
    posterImage = nil
    poster.image = nil
    guard let url = URL(string: source), !source.isEmpty else { return }
    posterTask = Task { @MainActor [weak self] in
      let asset = AVURLAsset(url: url)
      guard let loaded = try? await asset.load(.duration, .tracks) else { return }
      let duration = loaded.0
      var width = 0.0
      var height = 0.0
      if let track = loaded.1.first(where: { $0.mediaType == .video }),
        let geometry = try? await track.load(.naturalSize, .preferredTransform) {
        let shown = geometry.0.applying(geometry.1)
        width = abs(shown.width)
        height = abs(shown.height)
      }
      guard let self, !Task.isCancelled else { return }
      let seconds = duration.seconds.isFinite ? duration.seconds : 0
      self.onMetadata(["width": width, "height": height, "duration": seconds])
      guard width > 0 else { return }
      self.film = (asset, seconds)
      await self.takePoster()
    }
  }

  /// Another film took the player: the still becomes the frame this one was left at. The old one shows until then.
  private func movePoster() {
    guard film != nil else { return }
    posterTask?.cancel()
    posterTask = Task { @MainActor [weak self] in await self?.takePoster() }
  }

  private func takePoster() async {
    guard let film else { return }
    let generator = AVAssetImageGenerator(asset: film.asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 1280, height: 1280)
    if posterTime > 0 {
      // By default any keyframe near the time will do, seconds away from where the film was left.
      generator.requestedTimeToleranceBefore = .zero
      generator.requestedTimeToleranceAfter = .zero
    }
    let at = max(0.05, min(posterTime, max(0, film.duration - 0.1)))
    let time = CMTime(seconds: at, preferredTimescale: 600)
    guard let still = try? await generator.image(at: time), !Task.isCancelled else { return }
    posterImage = still.image
    posterFrame = still.actualTime
    drawPoster()
  }

  /// Copies the frame shown here to the clipboard. False: there is none yet.
  func copyFrame() async throws -> Bool {
    let still = film.flatMap { film in
      posterImage.map { _ in T3ShuttleFrame(asset: film.asset, time: posterFrame, inverted: inverted) }
    }
    guard let frame = poster.isHidden ? T3ShuttleEngine.shared.frame : still else { return false }
    try await frame.copy()
    return true
  }

  private func drawPoster() {
    guard let posterImage else { return }
    guard inverted else {
      poster.image = UIImage(cgImage: posterImage)
      return
    }
    let image = T3ShuttleEngine.inverted(CIImage(cgImage: posterImage))
    poster.image = CIContext().createCGImage(image, from: image.extent).map { UIImage(cgImage: $0) }
  }
}
