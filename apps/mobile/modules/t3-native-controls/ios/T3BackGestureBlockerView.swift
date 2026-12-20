import ExpoModulesCore
import UIKit

/// Wraps a control that is dragged sideways, such as a seek bar, so the drag never swipes the screen back. One that is
/// dragged only at times, such as a zoomed video, turns it off in between.
final class T3BackGestureBlockerView: ExpoView {
  var active = true

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addGestureRecognizer(T3BackGestureBlocker(owner: self) { [weak self] in self?.active == true })
  }
}
