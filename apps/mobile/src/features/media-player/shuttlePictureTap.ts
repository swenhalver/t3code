export const DOUBLE_TAP_MS = 350;

/** The last tap that may still become the first half of a double-tap. */
export interface PictureTap {
  readonly at: number;
  readonly side: -1 | 0 | 1;
}

/**
 * What a tap on the picture does. Inline it plays or pauses; in full screen it only shows or hides the controls.
 * A second tap on the same outer side within 350 ms jumps that way, and toggles once more to take the first tap back.
 */
export function pictureTap(input: {
  readonly fullscreen: boolean;
  /** Where it landed across the picture, 0 (left) to 1 (right). */
  readonly fraction: number;
  readonly now: number;
  readonly last: PictureTap | null;
}): {
  readonly toggle: "playback" | "controls";
  readonly skip: -1 | 0 | 1;
  readonly last: PictureTap | null;
} {
  const { fraction, last, now } = input;
  const toggle = input.fullscreen ? "controls" : "playback";
  const side = fraction < 0.35 ? -1 : fraction > 0.65 ? 1 : 0;
  if (side !== 0 && last?.side === side && now - last.at <= DOUBLE_TAP_MS) {
    return { toggle, skip: side, last: null };
  }
  return { toggle, skip: 0, last: { at: now, side } };
}
