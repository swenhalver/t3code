import { requireNativeView, requireOptionalNativeModule } from "expo";
import { Platform, View, type ViewProps } from "react-native";

function resolveBackGestureBlocker() {
  if (Platform.OS !== "ios") return null;
  try {
    const module = requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly T3NativeControls_BackGestureBlocker?: unknown };
    }>("T3NativeControls");
    if (!module?.ViewPrototypes?.T3NativeControls_BackGestureBlocker) return null;
    return requireNativeView<ViewProps>("T3NativeControls", "BackGestureBlocker");
  } catch {
    return null;
  }
}

/**
 * Wrap a control that is dragged sideways in this. iOS 26 swipes the screen back from anywhere on it, and JS
 * responders can't hold that gesture off, so without it the drag moves the page instead of the control.
 */
export const BackGestureBlocker = resolveBackGestureBlocker() ?? View;
