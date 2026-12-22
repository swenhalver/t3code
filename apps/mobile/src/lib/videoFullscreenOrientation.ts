import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

type OrientationAction = "open" | "landscape" | "rotate" | "leave" | "close";

interface OrientationControls {
  readonly videoFullscreenOrientation?: (action: OrientationAction) => Promise<string>;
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
 * The portrait-only iPhone app may turn while a full-screen video is open ("open"), goes sideways for a wide one unless
 * it already is ("landscape"), swaps portrait and one sideways view on the player's Rotate button ("rotate"), and returns
 * to portrait when it closes ("leave" right before, "close" after). Going sideways and back works under the rotation
 * lock too. Settles once iOS was asked.
 */
export async function videoFullscreenOrientation(action: OrientationAction): Promise<void> {
  if (!canRotateFullscreenVideo) return;
  await controls?.videoFullscreenOrientation?.(action).catch(() => undefined);
}
