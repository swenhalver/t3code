import UIKit

/// While `isActive`, a drag that starts in `owner` belongs to it, so the stack's back gestures
/// (iOS 26's full-screen one included) wait for this recognizer to fail instead of moving the page.
public final class T3BackGestureBlocker: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
  private weak var owner: UIView?
  private let isActive: () -> Bool

  public init(owner: UIView, isActive: @escaping () -> Bool = { true }) {
    self.owner = owner
    self.isActive = isActive
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesEnded = false
    delegate = self
  }

  public override func shouldBeRequiredToFail(by otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    var responder = owner?.next
    while let current = responder {
      if let navigation = current as? UINavigationController {
        if otherGestureRecognizer === navigation.interactivePopGestureRecognizer { return true }
        if #available(iOS 26.0, *),
           otherGestureRecognizer === navigation.interactiveContentPopGestureRecognizer { return true }
      }
      responder = current.next
    }
    return false
  }

  public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    isActive()
  }

  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}
