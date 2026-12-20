export const DOUBLE_TAP_MS = 350;

/** The last tap that may still become the first half of a double-tap. */
export interface PictureTap {
  readonly at: number;
  readonly side: -1 | 0 | 1;
  readonly action: "start" | "controls" | null;
}

/**
 * What a tap on the picture does: it shows or hides the controls and never pauses; only an inline video that has not
 * been started yet starts. A second tap on the same outer side within 350 ms jumps that way and takes back what the
 * first one did to the controls. Zoomed in there are no controls to show, so only the double-tap is left.
 */
export function pictureTap(input: {
  /** An inline video nobody has played yet: the picture is its play button. */
  readonly startable: boolean;
  readonly zoomed: boolean;
  /** Where it landed across the picture, 0 (left) to 1 (right). */
  readonly fraction: number;
  readonly now: number;
  readonly last: PictureTap | null;
}): {
  readonly action: "start" | "controls" | null;
  readonly skip: -1 | 0 | 1;
  readonly last: PictureTap | null;
} {
  const { fraction, last, now } = input;
  const side = fraction < 0.35 ? -1 : fraction > 0.65 ? 1 : 0;
  if (side !== 0 && last?.side === side && now - last.at <= DOUBLE_TAP_MS) {
    return { action: last.action === "controls" ? "controls" : null, skip: side, last: null };
  }
  const action = input.zoomed ? null : input.startable ? "start" : "controls";
  return { action, skip: 0, last: { at: now, side, action } };
}
