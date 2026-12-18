/**
 * Where the iPad's floating video sits. Positions are the picture's top-left corner in the window. The functions marked
 * "worklet" also run on the UI thread, while the picture is dragged and while the keyboard moves.
 */
export type FloatingCorner = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";

export const FLOATING_CORNERS = ["topLeft", "topRight", "bottomLeft", "bottomRight"] as const;

export interface FloatingSize {
  readonly width: number;
  readonly height: number;
}

export interface FloatingPoint {
  readonly x: number;
  readonly y: number;
}

/** A bar at the window's foot that a bottom corner rests above: the tab bar, a thread's composer. */
export interface FloatingObstacle {
  readonly left: number;
  readonly right: number;
  /** From the window's bottom edge to the bar's top, with the keyboard down. */
  readonly height: number;
  /** A bar that rides up with the keyboard sinks this far into its own bottom inset; null: the keyboard covers it. */
  readonly keyboardOverlap: number | null;
}

export interface FloatingGeometry {
  readonly window: FloatingSize;
  readonly insets: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  };
  readonly size: FloatingSize;
  readonly obstacles: ReadonlyArray<FloatingObstacle>;
}

export const FLOATING_MARGIN = 11;

// A 16:9 picture is 378 x 213, as in YouTube's iPad app. Other shapes cover the same area, but none is taller than
// this: a portrait video stays small and narrow.
const PICTURE_WIDTH = 378;
const PICTURE_AREA = (PICTURE_WIDTH * PICTURE_WIDTH * 9) / 16;
const PICTURE_MAX_HEIGHT = 284;
// Both 44 pt buttons fit side by side, and over a third of a wide strip stays clear for dragging and tapping.
const PICTURE_MIN_WIDTH = 120;
const PICTURE_MIN_HEIGHT = 80;

// Under this the app itself goes to its one-column phone layout, where the picture would cover most of a list.
const MIN_WINDOW = { width: 600, height: 480 };

/** Seconds of the release speed the picture carries on for when choosing its corner. */
const THROW_SECONDS = 0.25;

export function floatingPlayerFits(window: FloatingSize): boolean {
  return window.width >= MIN_WINDOW.width && window.height >= MIN_WINDOW.height;
}

/** The picture's size for a video of `aspect` (width / height; null until known). Extreme shapes are letterboxed. */
export function floatingPlayerSize(aspect: number | null): FloatingSize {
  const shape = aspect !== null && aspect > 0 && Number.isFinite(aspect) ? aspect : 16 / 9;
  const height = Math.min(
    Math.sqrt(PICTURE_AREA / shape),
    PICTURE_WIDTH / shape,
    PICTURE_MAX_HEIGHT,
  );
  return {
    width: Math.round(Math.max(PICTURE_MIN_WIDTH, height * shape)),
    height: Math.round(Math.max(PICTURE_MIN_HEIGHT, height)),
  };
}

/** The least a finger is given to hit, in points. */
const TARGET = 44;
/** ShuttleCenterRow: its full size, compact, and compact with the skips under play/pause. */
const ROW = { width: 224, height: 64 };
const COMPACT_ROW = { width: 148, height: TARGET };
const STACKED_ROW = { width: 96, height: 96 };
/** Clear of the picture's sides, so the seek line's knob shows whole at both ends. */
const SEEK_INSET = 12;

type Box = FloatingPoint & FloatingSize;

/** Touch areas inside the picture; none overlap. */
export interface FloatingControlsFit {
  readonly fullscreen: Box;
  readonly close: Box;
  readonly row: Box;
  readonly arrangement: "full" | "compact" | "stacked" | "playOnly";
  readonly seek: Box;
  readonly time: boolean;
}

/**
 * Where the controls go over a picture of `size`: full screen and close in the top corners, play/pause and the skips in
 * the middle, the seek line along the foot. A strip too low for that loses the time and the skips.
 */
export function floatingControlsFit(size: FloatingSize): FloatingControlsFit {
  const { width, height } = size;
  const target = (x: number, y: number) => ({ x, y, width: TARGET, height: TARGET });
  if (height < 2 * TARGET) {
    // A strip too low for two rows: everything in one.
    const y = (height - TARGET) / 2;
    const seekLeft = 2 * TARGET + SEEK_INSET;
    return {
      fullscreen: target(0, y),
      row: target(TARGET, y),
      seek: { ...target(seekLeft, y), width: width - TARGET - SEEK_INSET - seekLeft },
      close: target(width - TARGET, y),
      arrangement: "playOnly",
      time: false,
    };
  }
  const foot = height - TARGET;
  const arrangement =
    width < COMPACT_ROW.width
      ? "stacked"
      : width < ROW.width || foot - TARGET < ROW.height
        ? "compact"
        : "full";
  const row = { full: ROW, compact: COMPACT_ROW, stacked: STACKED_ROW }[arrangement];
  return {
    fullscreen: target(0, 0),
    close: target(width - TARGET, 0),
    // Centred, or between the corner buttons where the picture is low; only wide ones are.
    row: {
      ...row,
      x: (width - row.width) / 2,
      y: Math.min((height - row.height) / 2, foot - row.height),
    },
    arrangement,
    seek: { x: SEEK_INSET, y: foot, width: width - 2 * SEEK_INSET, height: TARGET },
    time: true,
  };
}

/** The resting place for `corner`, above whatever is under it, with the keyboard `keyboard` points tall. */
export function cornerPosition(
  geometry: FloatingGeometry,
  corner: FloatingCorner,
  keyboard: number,
): FloatingPoint {
  "worklet";
  const { window, insets, size, obstacles } = geometry;
  const minX = insets.left + FLOATING_MARGIN;
  const x =
    corner === "topLeft" || corner === "bottomLeft"
      ? minX
      : Math.max(minX, window.width - insets.right - FLOATING_MARGIN - size.width);
  const top = insets.top + FLOATING_MARGIN;
  if (corner === "topLeft" || corner === "topRight") return { x, y: top };
  let foot = Math.max(insets.bottom, keyboard);
  for (const bar of obstacles) {
    if (bar.right <= x || bar.left >= x + size.width) continue;
    const lift = bar.keyboardOverlap === null ? 0 : Math.max(0, keyboard - bar.keyboardOverlap);
    foot = Math.max(foot, bar.height + lift);
  }
  return { x, y: Math.max(top, window.height - foot - FLOATING_MARGIN - size.height) };
}

/** The corner a picture let go at `from` with `velocity` (points per second) springs to. */
export function cornerAfterRelease(
  geometry: FloatingGeometry,
  keyboard: number,
  from: FloatingPoint,
  velocity: FloatingPoint,
): FloatingCorner {
  "worklet";
  const x = from.x + velocity.x * THROW_SECONDS;
  const y = from.y + velocity.y * THROW_SECONDS;
  const left = cornerPosition(geometry, "topLeft", keyboard);
  const right = cornerPosition(geometry, "bottomRight", keyboard);
  const isLeft = x < (left.x + right.x) / 2;
  const bottom = cornerPosition(geometry, isLeft ? "bottomLeft" : "bottomRight", keyboard);
  const isTop = y < (left.y + bottom.y) / 2;
  if (isTop) return isLeft ? "topLeft" : "topRight";
  return isLeft ? "bottomLeft" : "bottomRight";
}

/** Whether at least a third of an inline player (its window frame) shows between the top and the bars at the foot. */
export function inlinePlayerOnScreen(
  frame: FloatingPoint & FloatingSize,
  window: FloatingSize,
  obstacles: ReadonlyArray<FloatingObstacle>,
  keyboard: number,
): boolean {
  if (!(frame.width > 0 && frame.height > 0)) return false;
  let foot = keyboard;
  for (const bar of obstacles) {
    if (bar.right <= frame.x || bar.left >= frame.x + frame.width) continue;
    const lift = bar.keyboardOverlap === null ? 0 : Math.max(0, keyboard - bar.keyboardOverlap);
    foot = Math.max(foot, bar.height + lift);
  }
  const wide = Math.min(window.width, frame.x + frame.width) - Math.max(0, frame.x);
  const tall = Math.min(window.height - foot, frame.y + frame.height) - Math.max(0, frame.y);
  return wide > 0 && tall > 0 && (wide * tall) / (frame.width * frame.height) >= 1 / 3;
}
