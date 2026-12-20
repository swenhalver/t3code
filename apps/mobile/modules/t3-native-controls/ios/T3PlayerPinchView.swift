import ExpoModulesCore
import UIKit

/// Around the iPad's floating player: its content follows a pinch, then springs back. One that ends far enough in or out
/// also tells React which, as the fingers lift, so that nothing of it is left for the view that opens.
final class T3PlayerPinchView: ExpoView {
  let onPinched = EventDispatcher()
  /// The player closes by bringing two fingers together and opens by spreading them; the pill only opens.
  var closes = true
  var active = true { didSet { pinch.isEnabled = active } }

  private lazy var pinch = T3PlayerPinch(player: self, target: self, action: #selector(pinchChanged))

  override func didMoveToWindow() {
    super.didMoveToWindow()
    pinch.view?.removeGestureRecognizer(pinch)
    transform = .identity
    if window != nil { surface?.addGestureRecognizer(pinch) }
  }

  /// The view with React Native's touch handler. On one above it, that handler would wait for the pinch to fail.
  private var surface: UIView? {
    var current = superview
    while let view = current {
      if (view.gestureRecognizers ?? []).contains(where: {
        NSStringFromClass(type(of: $0)) == "RCTSurfaceTouchHandler"
      }) { return view }
      current = view.superview
    }
    return nil
  }

  @objc private func pinchChanged() {
    switch pinch.state {
    case .began, .changed:
      let scale = closes ? min(max(pinch.scale, 0.3), 2) : 1 + min(max(pinch.scale - 1, 0), 1) * 0.15
      let x = (pinch.middle.x - bounds.midX) * (1 - scale)
      let y = (pinch.middle.y - bounds.midY) * (1 - scale)
      transform = CGAffineTransform(translationX: x, y: y).scaledBy(x: scale, y: scale)
    case .ended:
      if pinch.scale >= 1.25 {
        onPinched(["spread": true])
      } else if closes, pinch.scale <= 0.8 {
        onPinched(["spread": false])
      }
      settle()
    case .cancelled:
      settle()
    default:
      break
    }
  }

  private func settle() {
    guard !UIAccessibility.isReduceMotionEnabled else {
      transform = .identity
      return
    }
    UIView.animate(
      withDuration: 0.3, delay: 0, usingSpringWithDamping: 0.85, initialSpringVelocity: 0,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) { self.transform = .identity }
  }
}
