import ExpoModulesCore
import UIKit

/// Wraps a control that is dragged sideways, such as a seek bar, so the drag never swipes the screen back.
final class T3BackGestureBlockerView: ExpoView {
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addGestureRecognizer(T3BackGestureBlocker(owner: self))
  }
}
