import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { Platform, View, type ViewProps } from "react-native";

export interface BackGestureBlockerProps extends ViewProps {
  /** False lets the screen swipe back from here after all (default true). */
  readonly active?: boolean;
}

function resolveBackGestureBlocker() {
  if (Platform.OS !== "ios") return null;
  try {
    const module = requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly T3NativeControls_BackGestureBlocker?: unknown };
    }>("T3NativeControls");
    if (!module?.ViewPrototypes?.T3NativeControls_BackGestureBlocker) return null;
    return requireNativeView<BackGestureBlockerProps>("T3NativeControls", "BackGestureBlocker");
  } catch {
    return null;
  }
}

/**
 * Wrap a control that is dragged sideways in this. iOS 26 swipes the screen back from anywhere on it, and JS
 * responders can't hold that gesture off, so without it the drag moves the page instead of the control.
 */
export const BackGestureBlocker: ComponentType<BackGestureBlockerProps> =
  resolveBackGestureBlocker() ?? View;
