import AVFoundation
import MediaPlayer
import UIKit

/// Carries a Shuttle film's sound in the app's own process while the app is off screen, so it plays on without a gap.
///
/// The Shuttle player is a WebKit page, and WebKit on iOS pauses every `<video>` with sound as the app enters the
/// background (BackgroundProcessPlaybackRestricted). While a film plays on screen the app keeps a standby here (its
/// URL through the loopback cache and where it is, refreshed about once a second). When the app goes inactive, before
/// WebKit pauses anything, an AVPlayer starts silently on the same file, scheduled on the host clock to run in step
/// with the film. When the app enters the background its sound is turned on in the same main-thread turn in which
/// WebKit hears of it, so the film's sound stops as the carrier's starts. The session becomes non-mixable so the
/// carrier owns the lock screen's Now Playing and its controls. Coming back, the session is made mixable again (the
/// film's WebKit session must not interrupt it) and the page restarts the film silently from the carrier's time; once
/// the film runs in step it takes the sound back and the carrier fades out (`stop`).
@MainActor
final class T3ShuttleCarrier: NSObject {
  static let shared = T3ShuttleCarrier()

  /// Events for JS: warm, live, failed, returning, state.
  var emit: (([String: Any]) -> Void)?

  private struct Film {
    let id: String
    let url: URL
    let title: String
    let t: Double
    let rate: Double
    /// When `t` was read, in ms since 1970 (the page's Date.now()).
    let at: Double
    let duration: Double
    let skip: Double

    func position(atMs now: Double) -> Double { t + max(0, now - at) / 1000 * rate }
  }

  private enum Phase: String { case idle, warming, live, returning }

  /// How far ahead of the film the carrier is scheduled to join it: seek, preroll and the host-time start fit in it.
  private static let lead = 0.3
  /// Further off than this, a warming carrier is scheduled again.
  private static let tolerance = 0.04

  private var standby: Film?
  private var asset: AVURLAsset?
  private var film: Film?
  private var player: AVPlayer?
  private var phase = Phase.idle
  /// The carrier's clock is running (scheduled on the host clock).
  private var running = false
  /// Gone live before the carrier could start: its sound comes on as it starts.
  private var liveOnStart = false
  /// Bumped on every teardown and reschedule, so late seek and preroll callbacks are dropped.
  private var generation = 0
  private var attempts = 0
  /// When the scheduled carrier starts running (CACurrentMediaTime).
  private var startsAt: CFTimeInterval = 0
  private var observations: [NSKeyValueObservation] = []
  private var endObserver: NSObjectProtocol?
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private var fadeTimer: Timer?
  private var returnTimer: Timer?

  override private init() {
    super.init()
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
  }

  private static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

  /// Device-log lines for measuring the hand-off (Console or idevicesyslog: "T3ShuttleCarrier").
  private func log(_ message: String) {
    let offset: String
    if let player, let film, running {
      offset = String(format: " offset=%+.3fs", player.currentTime().seconds - film.position(atMs: Self.nowMs()))
    } else {
      offset = ""
    }
    NSLog("T3ShuttleCarrier %@ phase=%@ running=%@%@", message, phase.rawValue, running ? "yes" : "no", offset)
  }

  // MARK: - JS API

  /// A playing film that may need carrying (nil: none). While warming, a fresher position realigns the carrier.
  func setStandby(id: String, info: [String: Any]?) {
    guard let info, let urlText = info["url"] as? String, let url = URL(string: urlText) else {
      if standby?.id == id { standby = nil }
      // Paused while only inactive (Control Center): nothing to carry.
      if phase == .warming, film?.id == id { tearDown() }
      return
    }
    let next = Film(
      id: id, url: url, title: info["title"] as? String ?? "",
      t: info["t"] as? Double ?? 0, rate: max(0.1, info["rate"] as? Double ?? 1),
      at: info["at"] as? Double ?? Self.nowMs(), duration: info["duration"] as? Double ?? 0,
      skip: info["skip"] as? Double ?? 10
    )
    if standby?.url != url || asset == nil { prepare(url) }
    standby = next
    if phase == .warming, film?.id == id {
      film = next
      if running, CACurrentMediaTime() > startsAt + 0.1, let player, abs(player.currentTime().seconds - next.position(atMs: Self.nowMs())) > Self.tolerance {
        schedule()
      }
    }
  }

  /// Where the carrier is; nil when it is not carrying `id`.
  func state(id: String) -> [String: Any]? {
    guard let film, film.id == id, phase != .idle else { return nil }
    return snapshot(type: "state")
  }

  /// The film has the sound again (or the player went away): the carrier fades out and closes.
  func stop(id: String, fade: Bool) {
    guard let film, film.id == id, phase != .idle else { return }
    log(fade ? "stop (fade)" : "stop")
    guard fade, let player, player.rate != 0, player.volume > 0 else {
      tearDown()
      return
    }
    fadeTimer?.invalidate()
    let start = player.volume
    let began = CACurrentMediaTime()
    let length = 0.25
    let generation = generation
    fadeTimer = Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { [weak self] timer in
      MainActor.assumeIsolated {
        guard let self, self.generation == generation else { timer.invalidate(); return }
        let progress = min(1, (CACurrentMediaTime() - began) / length)
        self.player?.volume = start * Float(1 - progress)
        if progress >= 1 { timer.invalidate(); self.tearDown() }
      }
    }
  }

  // MARK: - App state

  @objc private func willResignActive() {
    guard phase == .idle, let standby else { return }
    warm(standby)
    log("warm")
  }

  @objc private func didEnterBackground() {
    if phase == .idle, let standby { warm(standby) }
    guard phase == .warming, let player else { return }
    phase = .live
    // Non-mixable: the lock screen shows this app's Now Playing only for a session that does not mix. WebKit's film is
    // being paused for the background anyway.
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .default, options: [])
    try? session.setActive(true)
    if running {
      player.volume = 1
    } else {
      liveOnStart = true
    }
    showNowPlaying()
    log("live (sound on)")
    emit?(snapshot(type: "live"))
  }

  @objc private func willEnterForeground() {
    guard phase == .live else { return }
    phase = .returning
    // The film's WebKit session is non-mixable; it must not interrupt the carrier before it has the sound back.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
    hideNowPlaying()
    log("returning")
    emit?(snapshot(type: "returning"))
  }

  @objc private func didBecomeActive() {
    switch phase {
    case .warming:
      // Inactive only (Control Center, a notification): the film never stopped.
      tearDown()
    case .returning, .live:
      if phase == .live {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        hideNowPlaying()
        phase = .returning
        emit?(snapshot(type: "returning"))
      }
      // The page normally takes the sound back within a second; never let the carrier play on over it.
      returnTimer?.invalidate()
      let generation = generation
      returnTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, self.generation == generation, self.phase == .returning, let film = self.film else { return }
          self.stop(id: film.id, fade: true)
        }
      }
    case .idle:
      break
    }
  }

  /// A call or another app's sound that ended while carrying: carry on when iOS says to.
  @objc nonisolated private func interrupted(_ notification: Notification) {
    guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      AVAudioSession.InterruptionType(rawValue: raw) == .ended,
      let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt,
      AVAudioSession.InterruptionOptions(rawValue: optionsRaw).contains(.shouldResume)
    else { return }
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        let carrier = T3ShuttleCarrier.shared
        guard carrier.phase == .live, let player = carrier.player else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        player.playImmediately(atRate: Float(carrier.film?.rate ?? 1))
      }
    }
  }

  // MARK: - Carrier

  private func prepare(_ url: URL) {
    let asset = AVURLAsset(url: url)
    self.asset = asset
    asset.loadValuesAsynchronously(forKeys: ["playable", "duration", "tracks"]) {}
  }

  private func warm(_ standby: Film) {
    let asset = (asset?.url == standby.url ? asset : nil) ?? AVURLAsset(url: standby.url)
    self.asset = asset
    let item = AVPlayerItem(asset: asset)
    item.audioTimePitchAlgorithm = .spectral
    let player = AVPlayer(playerItem: item)
    // Required by setRate(_:time:atHostTime:).
    player.automaticallyWaitsToMinimizeStalling = false
    player.volume = 0
    player.allowsExternalPlayback = false
    player.preventsDisplaySleepDuringVideoPlayback = false
    self.player = player
    film = standby
    phase = .warming
    running = false
    liveOnStart = false
    attempts = 0
    generation += 1
    let generation = generation
    observations = [
      item.observe(\.status, options: [.initial, .new]) { [weak self] _, _ in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, self.generation == generation, let item = self.player?.currentItem else { return }
            switch item.status {
            case .readyToPlay:
              // Only the sound is needed.
              for track in item.tracks where track.assetTrack?.mediaType == .video { track.isEnabled = false }
              if !self.running { self.schedule() }
            case .failed:
              self.fail()
            default:
              break
            }
          }
        }
      },
      player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, self.generation == generation, self.phase == .live else { return }
            self.updateNowPlaying()
            self.emit?(self.snapshot(type: "state"))
          }
        }
      },
    ]
    endObserver = NotificationCenter.default.addObserver(
      forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.generation == generation, self.phase == .live || self.phase == .returning else { return }
        self.updateNowPlaying()
        self.emit?(self.snapshot(type: "state"))
      }
    }
    emit?(snapshot(type: "warm"))
  }

  /// Seeks the silent carrier a little ahead of the film and starts it on the host clock as the film gets there.
  private func schedule() {
    guard let player, let film, player.currentItem?.status == .readyToPlay else { return }
    attempts += 1
    generation += 1
    let generation = generation
    player.rate = 0
    running = false
    let target = film.position(atMs: Self.nowMs() + Self.lead * 1000 / film.rate)
    let time = CMTime(seconds: target, preferredTimescale: 600)
    player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, self.generation == generation, finished, let player = self.player else { return }
          player.preroll(atRate: Float(film.rate)) { [weak self] _ in
            DispatchQueue.main.async {
              MainActor.assumeIsolated { self?.start(at: target, generation: generation) }
            }
          }
        }
      }
    }
  }

  /// Prerolled at `target`: runs from there on the host clock at the moment the film reaches it.
  private func start(at target: Double, generation: Int) {
    guard self.generation == generation, let player, let film else { return }
    let wait = (target - film.position(atMs: Self.nowMs())) / film.rate
    if wait < 0.005, attempts < 3 {
      schedule()
      return
    }
    let hostNow = CMClockGetTime(CMClockGetHostTimeClock())
    let host = CMTimeAdd(hostNow, CMTime(seconds: max(0, wait), preferredTimescale: 1_000_000_000))
    player.setRate(Float(film.rate), time: CMTime(seconds: target, preferredTimescale: 600), atHostTime: host)
    running = true
    startsAt = CACurrentMediaTime() + max(0, wait)
    log(String(format: "scheduled at %.3fs in %.3fs (attempt %d)", target, wait, attempts))
    if liveOnStart {
      liveOnStart = false
      player.volume = 1
      log("live on start (sound on)")
    }
  }

  private func fail() {
    guard let film else { return }
    let wasLive = phase == .live
    let id = film.id
    tearDown()
    if wasLive { emit?(["type": "failed", "id": id]) }
  }

  private func tearDown() {
    let wasLive = phase == .live
    generation += 1
    fadeTimer?.invalidate()
    fadeTimer = nil
    returnTimer?.invalidate()
    returnTimer = nil
    observations.forEach { $0.invalidate() }
    observations = []
    if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
    endObserver = nil
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    player = nil
    film = nil
    phase = .idle
    running = false
    liveOnStart = false
    hideNowPlaying()
    if wasLive {
      try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
    }
  }

  private func currentSeconds() -> Double {
    guard let player else { return film?.t ?? 0 }
    let seconds = player.currentTime().seconds
    return seconds.isFinite ? max(0, seconds) : film?.t ?? 0
  }

  private func isPlaying() -> Bool {
    guard let player else { return false }
    return player.timeControlStatus != .paused || player.rate != 0
  }

  private func snapshot(type: String) -> [String: Any] {
    [
      "type": type,
      "id": film?.id ?? "",
      "phase": phase.rawValue,
      "t": currentSeconds(),
      "rate": Double(player?.rate ?? 0) > 0 ? Double(player?.rate ?? 1) : film?.rate ?? 1,
      "playing": isPlaying(),
      "at": Self.nowMs(),
    ]
  }

  // MARK: - Lock screen

  private func showNowPlaying() {
    hideNowPlaying()
    let center = MPRemoteCommandCenter.shared()
    let skip = film?.skip ?? 10
    center.skipForwardCommand.preferredIntervals = [NSNumber(value: skip)]
    center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skip)]
    let handlers: [(MPRemoteCommand, (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus)] = [
      (center.playCommand, { [weak self] _ in self?.play() ?? .commandFailed }),
      (center.pauseCommand, { [weak self] _ in self?.pause() ?? .commandFailed }),
      (center.togglePlayPauseCommand, { [weak self] _ in
        guard let self else { return .commandFailed }
        return self.isPlaying() ? self.pause() : self.play()
      }),
      (center.skipForwardCommand, { [weak self] event in
        let by = (event as? MPSkipIntervalCommandEvent)?.interval ?? skip
        return self?.jump(by: by) ?? .commandFailed
      }),
      (center.skipBackwardCommand, { [weak self] event in
        let by = (event as? MPSkipIntervalCommandEvent)?.interval ?? skip
        return self?.jump(by: -by) ?? .commandFailed
      }),
      (center.changePlaybackPositionCommand, { [weak self] event in
        guard let self, let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
        return self.seek(to: event.positionTime)
      }),
    ]
    for (command, handler) in handlers {
      command.isEnabled = true
      let target = command.addTarget { event in MainActor.assumeIsolated { handler(event) } }
      commandTargets.append((command, target))
    }
    center.nextTrackCommand.isEnabled = false
    center.previousTrackCommand.isEnabled = false
    updateNowPlaying()
  }

  private func hideNowPlaying() {
    guard !commandTargets.isEmpty else { return }
    for (command, target) in commandTargets { command.removeTarget(target) }
    commandTargets = []
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }

  private func updateNowPlaying() {
    guard !commandTargets.isEmpty, let film else { return }
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: film.title,
      MPMediaItemPropertyArtist: "T3 Code",
      MPNowPlayingInfoPropertyElapsedPlaybackTime: currentSeconds(),
      MPNowPlayingInfoPropertyPlaybackRate: isPlaying() ? film.rate : 0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: film.rate,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue,
    ]
    let duration = player?.currentItem?.duration.seconds ?? film.duration
    if duration.isFinite, duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    MPNowPlayingInfoCenter.default().playbackState = isPlaying() ? .playing : .paused
  }

  private func play() -> MPRemoteCommandHandlerStatus {
    guard let player, let film else { return .noActionableNowPlayingItem }
    try? AVAudioSession.sharedInstance().setActive(true)
    if let item = player.currentItem, item.duration.isNumeric,
      player.currentTime().seconds >= item.duration.seconds - 0.1 {
      player.seek(to: .zero)
    }
    player.volume = 1
    player.playImmediately(atRate: Float(film.rate))
    updateNowPlaying()
    return .success
  }

  private func pause() -> MPRemoteCommandHandlerStatus {
    guard let player else { return .noActionableNowPlayingItem }
    player.pause()
    updateNowPlaying()
    return .success
  }

  private func jump(by seconds: Double) -> MPRemoteCommandHandlerStatus {
    seek(to: currentSeconds() + seconds)
  }

  private func seek(to seconds: Double) -> MPRemoteCommandHandlerStatus {
    guard let player else { return .noActionableNowPlayingItem }
    var target = max(0, seconds)
    if let duration = player.currentItem?.duration, duration.isNumeric { target = min(target, duration.seconds - 0.1) }
    let time = CMTime(seconds: target, preferredTimescale: 600)
    player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self else { return }
          self.updateNowPlaying()
          if self.phase == .live { self.emit?(self.snapshot(type: "state")) }
        }
      }
    }
    return .success
  }
}
