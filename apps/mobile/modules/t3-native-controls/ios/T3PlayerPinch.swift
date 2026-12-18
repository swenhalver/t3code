import UIKit.UIGestureRecognizerSubclass

/// A pinch on the floating player, judged only by the distance between two fingers, so they may lie any way round and
/// turn. One of them may start outside the player: it sits on React Native's surface, which gets every touch, and leaves
/// a single touch alone. Once two fingers pinch, it takes both away from whatever had them.
final class T3PlayerPinch: UIGestureRecognizer {
  /// How far outside the player a finger may start and still be on it.
  private static let fingerSlop: CGFloat = 11
  /// How far outside the player the point midway between the fingers may be.
  private static let middleSlop: CGFloat = 44
  /// How much the distance must change before this is a pinch rather than two resting fingers.
  private static let hysteresis: CGFloat = 8

  private weak var player: UIView?
  private var fingers: [UITouch] = []
  private var onPlayer = false
  private var startDistance: CGFloat = 0
  /// The distance between the fingers over what it was when the second one landed.
  private(set) var scale: CGFloat = 1
  /// Midway between the fingers as the pinch began, in the player's coordinates.
  private(set) var middle = CGPoint.zero

  init(player: UIView, target: Any, action: Selector) {
    self.player = player
    super.init(target: target, action: action)
    delaysTouchesEnded = false
  }

  /// A scroll or drag the first finger began must not end it; the pinch ends them instead.
  override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    for touch in touches {
      guard state == .possible, fingers.count < 2 else {
        ignore(touch, for: event)
        continue
      }
      fingers.append(touch)
      onPlayer = onPlayer || startsOnPlayer(touch)
    }
    guard state == .possible, fingers.count == 2, startDistance == 0, let player else { return }
    middle = midpoint(in: player)
    guard onPlayer, player.bounds.insetBy(dx: -Self.middleSlop, dy: -Self.middleSlop).contains(middle) else {
      state = .failed
      return
    }
    startDistance = max(1, distance())
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard startDistance > 0 else { return }
    let distance = distance()
    scale = distance / startDistance
    if state != .possible {
      state = .changed
    } else if abs(distance - startDistance) >= Self.hysteresis {
      takeFingers()
      state = .began
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    state = state == .possible ? .failed : .ended
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    state = state == .possible ? .failed : .cancelled
  }

  override func reset() {
    super.reset()
    fingers = []
    onPlayer = false
    startDistance = 0
    scale = 1
  }

  /// Something lying over the player, such as a dialog, keeps its own touches.
  private func startsOnPlayer(_ touch: UITouch) -> Bool {
    guard let player else { return false }
    let point = touch.location(in: player)
    if player.bounds.contains(point) { return touch.view?.isDescendant(of: player) == true }
    return player.bounds.insetBy(dx: -Self.fingerSlop, dy: -Self.fingerSlop).contains(point)
  }

  private func midpoint(in view: UIView) -> CGPoint {
    let first = fingers[0].location(in: view)
    let second = fingers[1].location(in: view)
    return CGPoint(x: (first.x + second.x) / 2, y: (first.y + second.y) / 2)
  }

  /// In the window, which the pinch itself does not scale.
  private func distance() -> CGFloat {
    let first = fingers[0].location(in: nil)
    let second = fingers[1].location(in: nil)
    return hypot(first.x - second.x, first.y - second.y)
  }

  /// Turning a recognizer off and on cancels it: React Native's touches (a press, the seek line), the player's drag, a
  /// scroll under the outside finger. None gets these fingers back.
  private func takeFingers() {
    guard let surface = view else { return }
    for finger in fingers {
      for other in finger.gestureRecognizers ?? []
      where other !== self && other.isEnabled && other.view?.isDescendant(of: surface) == true {
        other.isEnabled = false
        other.isEnabled = true
      }
    }
  }
}
