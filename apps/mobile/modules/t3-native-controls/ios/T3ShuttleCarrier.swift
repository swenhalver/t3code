import AVFoundation
import MediaPlayer
import UIKit

/// Carries a Shuttle film's sound in the app's own process, so it plays on without a gap when its WebKit page cannot:
/// when the app leaves the screen (WebKit pauses every `<video>` with sound there, BackgroundProcessPlaybackRestricted)
/// and when the film's screen is left inside the app (the now-playing bar plays it on).
///
/// While a film plays on screen the app keeps a standby here (its URL through the loopback cache and where it is,
/// refreshed about once a second), and a silent AVPlayer runs on the same file in step with it, scheduled on the host
/// clock (the warm carrier). Handing the sound over is then only turning that player up as the film stops: at
/// didEnterBackground, the same main-thread turn in which WebKit hears of it, or when the app asks (`carry`) as it
/// pauses the film. The carrying player owns the lock screen's Now Playing and controls while the app is away (the
/// session is non-mixable then; mixable on screen, where WebKit's film must not interrupt it). A page takes the sound
/// back by running its film silently in step with the carrier, then asks it to fade out (`stop`).
@MainActor
final class T3ShuttleCarrier: NSObject {
  static let shared = T3ShuttleCarrier()

  /// Events for JS: warm, live, audible, returning, state, replaced, failed.
  var emit: (([String: Any]) -> Void)?

  private var standby: T3CarrierPlayer.Film?
  private var asset: AVURLAsset?
  /// Silent, in step with the film playing on screen.
  private var warm: T3CarrierPlayer?
  /// Has the sound.
  private var carrying: T3CarrierPlayer?
  private var inBackground = UIApplication.shared.applicationState == .background
  private var commandTargets: [(MPRemoteCommand, Any)] = []
  private var returnTimer: Timer?
  private var tick: Timer?

  override private init() {
    super.init()
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
  }

  nonisolated static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

  /// Device-log lines for measuring hand-offs (Console or idevicesyslog: "T3ShuttleCarrier").
  func log(_ message: String) {
    NSLog("T3ShuttleCarrier %@ warm=%@ carrying=%@", message, warm?.describe() ?? "-", carrying?.describe() ?? "-")
  }

  // MARK: - JS API

  /// A film playing with sound on screen (nil: none for `id`). Keeps the warm carrier in step with it.
  func setStandby(id: String, info: [String: Any]?) {
    guard let info, let film = T3CarrierPlayer.Film(id: id, info: info) else {
      if standby?.id == id { standby = nil }
      if warm?.film.id == id { dropWarm() }
      return
    }
    if asset?.url != film.url {
      let asset = AVURLAsset(url: film.url)
      asset.loadValuesAsynchronously(forKeys: ["playable", "duration", "tracks"]) {}
      self.asset = asset
    }
    standby = film
    // The carrier already plays this very film on (a page taking it back): no second one.
    if carrying?.film.id == id { return }
    if let warm, warm.film.id == id, warm.film.url == film.url {
      warm.follow(film)
    } else {
      dropWarm()
      let player = T3CarrierPlayer(film: film, asset: asset ?? AVURLAsset(url: film.url), owner: self)
      warm = player
      player.start(audible: false)
    }
  }

  /// The film's screen was left inside the app: the warm carrier (or a new one) has the sound from now. True when it
  /// is already audible; otherwise "audible" follows as it starts, and the page should keep playing until then.
  func carry(id: String, info: [String: Any]?) -> Bool {
    if let carrying, carrying.film.id == id { return carrying.audible }
    let player: T3CarrierPlayer
    if let warm, warm.film.id == id {
      player = warm
      self.warm = nil
      if let info, let film = T3CarrierPlayer.Film(id: id, info: info) { player.follow(film) }
    } else {
      guard let info, let film = T3CarrierPlayer.Film(id: id, info: info) else { return false }
      let asset = self.asset?.url == film.url ? self.asset : nil
      player = T3CarrierPlayer(film: film, asset: asset ?? AVURLAsset(url: film.url), owner: self)
      player.start(audible: false)
    }
    promote(player, away: false)
    player.makeAudible()
    log("carry")
    return player.audible
  }

  /// A page takes over the carried film (the now-playing bar's thread opened): later calls use `newId`.
  func adopt(id: String, newId: String) -> [String: Any]? {
    guard let carrying, carrying.film.id == id else { return nil }
    carrying.rename(newId)
    return carrying.snapshot(type: "state")
  }

  /// Where the carrier with the sound is; nil when it is not carrying `id`.
  func state(id: String) -> [String: Any]? {
    guard let carrying, carrying.film.id == id else { return nil }
    return carrying.snapshot(type: "state")
  }

  /// Play, pause, seek (seconds) or skip (seconds, signed) the carried film (the now-playing bar).
  func command(id: String, name: String, value: Double) {
    guard let carrying, carrying.film.id == id else { return }
    switch name {
    case "play":
      try? AVAudioSession.sharedInstance().setActive(true)
      carrying.play()
    case "pause": carrying.pause()
    case "seek": carrying.seek(to: value)
    case "skip": carrying.seek(to: carrying.seconds + value)
    default: break
    }
  }

  /// The film has the sound again, or the player went away: the carrier fades out (or stops) and closes.
  func stop(id: String, fade: Bool) {
    if let carrying, carrying.film.id == id {
      log(fade ? "stop (fade)" : "stop")
      self.carrying = nil
      returnTimer?.invalidate()
      returnTimer = nil
      endCarrying()
      carrying.close(fade: fade)
    }
    if warm?.film.id == id { dropWarm() }
  }

  // MARK: - App state

  @objc private func willResignActive() {
    if let warm { emit?(warm.snapshot(type: "warm")) }
  }

  @objc private func didEnterBackground() {
    inBackground = true
    if let warm {
      // WebKit is pausing the film for the background as of this turn.
      self.warm = nil
      promote(warm, away: true)
      warm.makeAudible()
      log("live (sound on)")
      emit?(warm.snapshot(type: "live"))
    }
    guard carrying != nil else { return }
    // Non-mixable: the lock screen shows this app's Now Playing only for a session that does not mix.
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .default, options: [])
    try? session.setActive(true)
    showNowPlaying()
  }

  @objc private func willEnterForeground() {
    inBackground = false
    guard let carrying else { return }
    // The film's WebKit session is non-mixable; it must not interrupt the carrier before it has the sound back.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
    hideNowPlaying()
    if carrying.away {
      log("returning")
      emit?(carrying.snapshot(type: "returning"))
    }
  }

  @objc private func didBecomeActive() {
    inBackground = false
    guard let carrying, carrying.away else { return }
    // The page normally takes the sound back within a second; never let the carrier play on over it.
    returnTimer?.invalidate()
    let id = carrying.film.id
    returnTimer = Timer.scheduledTimer(withTimeInterval: 8, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, let carrying = self.carrying, carrying.film.id == id, carrying.away else { return }
        self.stop(id: id, fade: true)
      }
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
        guard carrier.inBackground, let carrying = carrier.carrying else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        carrying.play()
      }
    }
  }

  // MARK: - Players

  private func promote(_ player: T3CarrierPlayer, away: Bool) {
    if let old = carrying, old !== player {
      // One item at a time: the film that was on screen wins over a paused now-playing item.
      emit?(["type": "replaced", "id": old.film.id])
      old.close(fade: false)
    }
    player.away = away
    carrying = player
    tick?.invalidate()
    tick = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, let carrying = self.carrying, carrying.isPlaying else { return }
        self.emit?(carrying.snapshot(type: "state"))
      }
    }
  }

  private func endCarrying() {
    tick?.invalidate()
    tick = nil
    hideNowPlaying()
    if inBackground {
      try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
    }
  }

  private func dropWarm() {
    warm?.close(fade: false)
    warm = nil
  }

  /// Callbacks from a player.
  func playerChanged(_ player: T3CarrierPlayer) {
    guard player === carrying else { return }
    updateNowPlaying()
    emit?(player.snapshot(type: "state"))
  }

  func playerAudible(_ player: T3CarrierPlayer) {
    guard player === carrying else { return }
    log("audible")
    emit?(player.snapshot(type: "audible"))
  }

  func playerFailed(_ player: T3CarrierPlayer) {
    if player === warm {
      warm = nil
    } else if player === carrying {
      carrying = nil
      endCarrying()
      emit?(["type": "failed", "id": player.film.id])
    }
    player.close(fade: false)
  }

  // MARK: - Lock screen

  private func showNowPlaying() {
    hideNowPlaying()
    let center = MPRemoteCommandCenter.shared()
    let skip = carrying?.film.skip ?? 10
    center.skipForwardCommand.preferredIntervals = [NSNumber(value: skip)]
    center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skip)]
    let handlers: [(MPRemoteCommand, (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus)] = [
      (center.playCommand, { [weak self] _ in self?.remote("play") ?? .commandFailed }),
      (center.pauseCommand, { [weak self] _ in self?.remote("pause") ?? .commandFailed }),
      (center.togglePlayPauseCommand, { [weak self] _ in
        guard let self, let carrying = self.carrying else { return .noActionableNowPlayingItem }
        return self.remote(carrying.isPlaying ? "pause" : "play")
      }),
      (center.skipForwardCommand, { [weak self] event in
        self?.remote("skip", (event as? MPSkipIntervalCommandEvent)?.interval ?? skip) ?? .commandFailed
      }),
      (center.skipBackwardCommand, { [weak self] event in
        self?.remote("skip", -((event as? MPSkipIntervalCommandEvent)?.interval ?? skip)) ?? .commandFailed
      }),
      (center.changePlaybackPositionCommand, { [weak self] event in
        guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
        return self?.remote("seek", event.positionTime) ?? .commandFailed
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

  private func remote(_ name: String, _ value: Double = 0) -> MPRemoteCommandHandlerStatus {
    guard let carrying else { return .noActionableNowPlayingItem }
    command(id: carrying.film.id, name: name, value: value)
    return .success
  }

  private func hideNowPlaying() {
    guard !commandTargets.isEmpty else { return }
    for (command, target) in commandTargets { command.removeTarget(target) }
    commandTargets = []
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }

  private func updateNowPlaying() {
    guard !commandTargets.isEmpty, let carrying else { return }
    let film = carrying.film
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: film.title,
      MPMediaItemPropertyArtist: "T3 Code",
      MPNowPlayingInfoPropertyElapsedPlaybackTime: carrying.seconds,
      MPNowPlayingInfoPropertyPlaybackRate: carrying.isPlaying ? film.rate : 0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: film.rate,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue,
    ]
    let duration = carrying.duration
    if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    MPNowPlayingInfoCenter.default().playbackState = carrying.isPlaying ? .playing : .paused
  }
}

/// One AVPlayer on a film's file, started on the host clock in step with where the film is.
@MainActor
final class T3CarrierPlayer {
  struct Film {
    var id: String
    let url: URL
    let title: String
    let t: Double
    let rate: Double
    /// When `t` was read, in ms since 1970 (the page's Date.now()).
    let at: Double
    let duration: Double
    let skip: Double

    init?(id: String, info: [String: Any]) {
      guard let text = info["url"] as? String, let url = URL(string: text) else { return nil }
      self.id = id
      self.url = url
      title = info["title"] as? String ?? ""
      t = max(0, info["t"] as? Double ?? 0)
      rate = max(0.1, info["rate"] as? Double ?? 1)
      at = info["at"] as? Double ?? T3ShuttleCarrier.nowMs()
      duration = info["duration"] as? Double ?? 0
      skip = info["skip"] as? Double ?? 10
    }

    func position(atMs now: Double) -> Double { t + max(0, now - at) / 1000 * rate }
  }

  /// How far ahead of the film the carrier is scheduled to join it: seek, preroll and the host-time start fit in it.
  private static let lead = 0.3
  /// Further off than this, a silent carrier is scheduled again.
  private static let tolerance = 0.04

  private(set) var film: Film
  /// The page that played the film waits to take it back when the app returns.
  var away = false
  private(set) var audible = false
  private weak var owner: T3ShuttleCarrier?
  private let player: AVPlayer
  private var running = false
  private var startsAt: CFTimeInterval = 0
  private var audibleOnStart = false
  private var generation = 0
  private var attempts = 0
  private var observations: [NSKeyValueObservation] = []
  private var endObserver: NSObjectProtocol?
  private var fadeTimer: Timer?
  private var audibleTimer: Timer?
  private var closed = false

  init(film: Film, asset: AVURLAsset, owner: T3ShuttleCarrier) {
    self.film = film
    self.owner = owner
    let item = AVPlayerItem(asset: asset)
    item.audioTimePitchAlgorithm = .spectral
    player = AVPlayer(playerItem: item)
    // Required by setRate(_:time:atHostTime:).
    player.automaticallyWaitsToMinimizeStalling = false
    player.volume = 0
    player.allowsExternalPlayback = false
    player.preventsDisplaySleepDuringVideoPlayback = false
  }

  var seconds: Double {
    let value = player.currentTime().seconds
    return value.isFinite ? max(0, value) : film.t
  }

  var duration: Double {
    let value = player.currentItem?.duration.seconds ?? .nan
    return value.isFinite && value > 0 ? value : film.duration
  }

  var isPlaying: Bool { player.rate != 0 || player.timeControlStatus != .paused }

  func describe() -> String {
    let offset = running ? String(format: " %+.3fs", seconds - film.position(atMs: T3ShuttleCarrier.nowMs())) : ""
    return "\(film.id.suffix(6))\(audible ? " audible" : "")\(running ? "" : " starting")\(offset)"
  }

  func snapshot(type: String) -> [String: Any] {
    [
      "type": type, "id": film.id, "away": away, "t": seconds,
      "rate": player.rate > 0 ? Double(player.rate) : film.rate, "playing": isPlaying,
      "at": T3ShuttleCarrier.nowMs(), "d": duration,
    ]
  }

  func rename(_ id: String) {
    film.id = id
    away = false
  }

  func start(audible: Bool) {
    guard let item = player.currentItem else { return }
    audibleOnStart = audible
    let generation = generation
    observations = [
      item.observe(\.status, options: [.initial, .new]) { [weak self] _, _ in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, self.generation == generation, !self.closed, let item = self.player.currentItem else { return }
            switch item.status {
            case .readyToPlay:
              // Only the sound is needed.
              for track in item.tracks where track.assetTrack?.mediaType == .video { track.isEnabled = false }
              if !self.running { self.schedule() }
            case .failed:
              self.owner?.playerFailed(self)
            default:
              break
            }
          }
        }
      },
      player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, !self.closed, self.audible else { return }
            self.owner?.playerChanged(self)
          }
        }
      },
    ]
    endObserver = NotificationCenter.default.addObserver(
      forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, !self.closed else { return }
        self.owner?.playerChanged(self)
      }
    }
  }

  /// A fresher position of the film playing on screen: rescheduled if the silent carrier is off by more than 40 ms.
  func follow(_ next: Film) {
    let rateChanged = next.rate != film.rate
    let id = film.id
    film = next
    film.id = id
    guard !audible, running, CACurrentMediaTime() > startsAt + 0.1 else { return }
    if rateChanged || abs(seconds - next.position(atMs: T3ShuttleCarrier.nowMs())) > Self.tolerance {
      attempts = 0
      schedule()
    }
  }

  /// Turns the sound on now if the carrier runs in step, else as it starts.
  func makeAudible() {
    // Silent until its host-time start anyway.
    player.volume = 1
    guard running else {
      audibleOnStart = true
      return
    }
    let remaining = startsAt - CACurrentMediaTime()
    if remaining <= 0 {
      audible = true
      return
    }
    audibleTimer?.invalidate()
    audibleTimer = Timer.scheduledTimer(withTimeInterval: remaining, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, !self.closed else { return }
        self.audible = true
        self.owner?.playerAudible(self)
      }
    }
  }

  func play() {
    if let item = player.currentItem, item.duration.isNumeric, seconds >= item.duration.seconds - 0.1 {
      player.seek(to: .zero)
    }
    player.volume = 1
    audible = true
    player.playImmediately(atRate: Float(film.rate))
    owner?.playerChanged(self)
  }

  func pause() {
    player.pause()
    owner?.playerChanged(self)
  }

  func seek(to target: Double) {
    var target = max(0, target)
    if duration > 0 { target = min(target, duration - 0.1) }
    let time = CMTime(seconds: target, preferredTimescale: 600)
    player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, !self.closed else { return }
          self.owner?.playerChanged(self)
        }
      }
    }
  }

  func close(fade: Bool) {
    guard !closed else { return }
    guard fade, audible, player.rate != 0 else {
      tearDown()
      return
    }
    closed = true
    fadeTimer?.invalidate()
    let start = player.volume
    let began = CACurrentMediaTime()
    let length = 0.25
    fadeTimer = Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { [weak self] timer in
      MainActor.assumeIsolated {
        guard let self else { timer.invalidate(); return }
        let progress = min(1, (CACurrentMediaTime() - began) / length)
        self.player.volume = start * Float(1 - progress)
        if progress >= 1 { timer.invalidate(); self.tearDown() }
      }
    }
  }

  private func tearDown() {
    closed = true
    generation += 1
    fadeTimer?.invalidate()
    audibleTimer?.invalidate()
    observations.forEach { $0.invalidate() }
    observations = []
    if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
    endObserver = nil
    player.pause()
    player.replaceCurrentItem(with: nil)
  }

  /// Seeks a little ahead of the film and starts there on the host clock as the film gets there.
  private func schedule() {
    guard !closed, player.currentItem?.status == .readyToPlay else { return }
    attempts += 1
    generation += 1
    let generation = generation
    player.rate = 0
    running = false
    let target = film.position(atMs: T3ShuttleCarrier.nowMs() + Self.lead * 1000 / film.rate)
    let time = CMTime(seconds: target, preferredTimescale: 600)
    let rate = Float(film.rate)
    player.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, self.generation == generation, finished, !self.closed else { return }
          self.player.preroll(atRate: rate) { [weak self] _ in
            DispatchQueue.main.async {
              MainActor.assumeIsolated { self?.run(from: target, generation: generation) }
            }
          }
        }
      }
    }
  }

  private func run(from target: Double, generation: Int) {
    guard self.generation == generation, !closed else { return }
    let wait = (target - film.position(atMs: T3ShuttleCarrier.nowMs())) / film.rate
    if wait < 0.005, attempts < 3 {
      schedule()
      return
    }
    let hostNow = CMClockGetTime(CMClockGetHostTimeClock())
    let host = CMTimeAdd(hostNow, CMTime(seconds: max(0, wait), preferredTimescale: 1_000_000_000))
    if audibleOnStart { player.volume = 1 }
    player.setRate(Float(film.rate), time: CMTime(seconds: target, preferredTimescale: 600), atHostTime: host)
    running = true
    startsAt = CACurrentMediaTime() + max(0, wait)
    owner?.log(String(format: "scheduled at %.3fs in %.3fs (attempt %d)", target, wait, attempts))
    if audibleOnStart {
      audibleOnStart = false
      audibleTimer?.invalidate()
      audibleTimer = Timer.scheduledTimer(withTimeInterval: max(0, wait), repeats: false) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, !self.closed else { return }
          self.audible = true
          self.owner?.playerAudible(self)
        }
      }
    }
  }
}
