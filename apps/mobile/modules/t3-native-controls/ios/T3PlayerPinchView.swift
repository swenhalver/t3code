import ExpoModulesCore
import UIKit

/// Around the iPad's floating player: its content follows a pinch, then springs back. One pinched far enough also tells
/// React, which turns the player into the pill, or the pill into the player, as it does.
final class T3PlayerPinchView: ExpoView {
  let onPinched = EventDispatcher()
  /// The pill opens by spreading two fingers; the player closes by bringing them together.
  var spreads = false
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
      let scale = spreads ? 1 + min(max(pinch.scale - 1, 0), 1) * 0.15 : min(max(pinch.scale, 0.3), 1)
      let x = (pinch.middle.x - bounds.midX) * (1 - scale)
      let y = (pinch.middle.y - bounds.midY) * (1 - scale)
      transform = CGAffineTransform(translationX: x, y: y).scaledBy(x: scale, y: scale)
    case .ended:
      if spreads ? pinch.scale >= 1.25 : pinch.scale <= 0.8 { onPinched() }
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
