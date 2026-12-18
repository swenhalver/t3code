import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

interface OrientationControls {
  readonly videoFullscreenOrientation?: (action: "open" | "rotate" | "close") => Promise<string>;
}

const controls =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<OrientationControls>("T3NativeControls")
    : null;

/** iPhone only: iPadOS ignores orientation requests while multitasking, and its screens already turn freely. */
export const canRotateFullscreenVideo =
  Platform.OS === "ios" &&
  !Platform.isPad &&
  typeof controls?.videoFullscreenOrientation === "function";

/**
 * The portrait-only iPhone app may turn while a full-screen video is open ("open"), swaps portrait and one sideways view
 * on the player's Rotate button even under the rotation lock ("rotate"), and returns to portrait when it closes ("close").
 */
export function videoFullscreenOrientation(action: "open" | "rotate" | "close") {
  if (!canRotateFullscreenVideo) return;
  void controls?.videoFullscreenOrientation?.(action).catch(() => undefined);
}
