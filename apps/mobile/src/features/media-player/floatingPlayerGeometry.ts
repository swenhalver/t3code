import {
  NOW_PLAYING_CARD_GAP,
  NOW_PLAYING_CARD_HEIGHT,
  NOW_PLAYING_COMPOSER_INSET,
} from "./nowPlayingState";
import { SHUTTLE_DEFAULT_DECK } from "./shuttlePlayerHost";

/**
 * Where the iPad's floating video sits. Positions are the picture's top-left corner in the window. The functions marked
 * "worklet" also run on the UI thread, while the picture is dragged and while the keyboard moves.
 */
export type FloatingCorner = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";

export const FLOATING_CORNERS = ["topLeft", "topRight", "bottomLeft", "bottomRight"] as const;

/** Where the player rests: the pill also docks to a thread's composer, as the now-playing bar does elsewhere. */
export type FloatingPlace = FloatingCorner | "dock";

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
  /** The thread on screen whose composer this is. */
  readonly threadId?: string;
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
  /** The composer the pill can dock to; null on a screen without one, and for the mini player. */
  readonly dock: FloatingObstacle | null;
}

export const FLOATING_MARGIN = 11;

/** How the player springs to the place it was let go for. */
export const PLACE_SPRING = { stiffness: 260, damping: 27, mass: 1 } as const;

// A 16:9 picture is 378 x 213, as in YouTube's iPad app. Other shapes cover the same area, but none is taller than
// this: a portrait video stays small and narrow.
const PICTURE_WIDTH = 378;
const PICTURE_AREA = (PICTURE_WIDTH * PICTURE_WIDTH * 9) / 16;
const PICTURE_MAX_HEIGHT = 284;
const PICTURE_MIN_WIDTH = 120;
const PICTURE_MIN_HEIGHT = 80;

// Under this the app itself goes to its one-column phone layout, where the picture would cover most of a list.
const MIN_WINDOW = { width: 600, height: 480 };

/** Seconds of the release speed the player carries on for when choosing its place. */
export const THROW_SECONDS = 0.25;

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

/** What the mini player pinches into: the now-playing pill, as wide as a wide picture. */
export const FLOATING_PILL_SIZE: FloatingSize = {
  width: PICTURE_WIDTH,
  height: NOW_PLAYING_CARD_HEIGHT,
};

/** How far the pill's foot must reach over the composer to dock: past a bottom corner's place, 11 pt above it. */
const DOCK_DEPTH = 24;
/** A docked pill let go this close to where it was stays docked. */
const UNDOCK_DISTANCE = 40;

/** The most of the window's height a player at `corner` may take, above whatever is under it there. */
function cornerRoom(geometry: FloatingGeometry, corner: FloatingCorner, keyboard: number): number {
  const { window, insets, obstacles, size } = geometry;
  const { x } = cornerPosition(geometry, corner, keyboard);
  const foot = footUnder(insets.bottom, obstacles, x, size.width, keyboard);
  return window.height - insets.top - foot - 2 * FLOATING_MARGIN;
}

/** The least of the picture that stays over the deck: the close button's height. */
const PICTURE_STRIP = 44;

/**
 * The player with its deck out, from its resting `geometry`: a wide picture's width whatever its shape, so the deck fits,
 * and taller by the deck. Where that is too tall the picture gives way, and past that the deck's settings scroll.
 */
export function floatingOpenBox(
  geometry: FloatingGeometry,
  corner: FloatingCorner,
  keyboard: number,
  deck: number,
) {
  const wide = { ...geometry, size: { ...geometry.size, width: PICTURE_WIDTH } };
  const room = cornerRoom(wide, corner, keyboard);
  const picture = Math.max(PICTURE_STRIP, Math.min(geometry.size.height, room - deck));
  return {
    width: PICTURE_WIDTH,
    height: picture + deck,
    picture,
    deckMax: Math.max(SHUTTLE_DEFAULT_DECK.video, room - PICTURE_STRIP),
  };
}

/** How far up from the window's bottom edge the bars and keyboard under a player at `x` reach. */
function footUnder(
  inset: number,
  obstacles: ReadonlyArray<FloatingObstacle>,
  x: number,
  width: number,
  keyboard: number,
): number {
  "worklet";
  let foot = Math.max(inset, keyboard);
  for (const bar of obstacles) {
    if (bar.right <= x || bar.left >= x + width) continue;
    const lift = bar.keyboardOverlap === null ? 0 : Math.max(0, keyboard - bar.keyboardOverlap);
    foot = Math.max(foot, bar.height + lift);
  }
  return foot;
}

/**
 * The resting place for `corner`, above whatever is under it, with the keyboard `keyboard` points tall. A player still
 * growing to the geometry's size is `now` big, with the edges at its corner already in place.
 */
export function cornerPosition(
  geometry: FloatingGeometry,
  corner: FloatingCorner,
  keyboard: number,
  now: FloatingSize = geometry.size,
): FloatingPoint {
  "worklet";
  const { window, insets, size, obstacles } = geometry;
  const minX = insets.left + FLOATING_MARGIN;
  const isLeft = corner === "topLeft" || corner === "bottomLeft";
  const restX = isLeft
    ? minX
    : Math.max(minX, window.width - insets.right - FLOATING_MARGIN - size.width);
  const x = isLeft ? restX : restX + size.width - now.width;
  const top = insets.top + FLOATING_MARGIN;
  if (corner === "topLeft" || corner === "topRight") return { x, y: top };
  const foot = footUnder(insets.bottom, obstacles, restX, size.width, keyboard);
  const restY = Math.max(top, window.height - foot - FLOATING_MARGIN - size.height);
  return { x, y: restY + size.height - now.height };
}

/** The docked pill's frame: exactly the now-playing bar's over that composer. */
export function dockFrame(
  geometry: FloatingGeometry,
  dock: FloatingObstacle,
  keyboard: number,
): FloatingPoint & FloatingSize {
  "worklet";
  const foot = footUnder(0, [dock], dock.left, 1, keyboard) + NOW_PLAYING_CARD_GAP;
  return {
    x: dock.left + NOW_PLAYING_COMPOSER_INSET,
    y: Math.max(
      geometry.insets.top + FLOATING_MARGIN,
      geometry.window.height - foot - NOW_PLAYING_CARD_HEIGHT,
    ),
    width: Math.max(0, dock.right - dock.left - 2 * NOW_PLAYING_COMPOSER_INSET),
    height: NOW_PLAYING_CARD_HEIGHT,
  };
}

/** The resting place for `place`. A docked pill still growing is `now` big, around the middle of its foot. */
export function restPosition(
  geometry: FloatingGeometry,
  place: FloatingPlace,
  keyboard: number,
  now: FloatingSize,
): FloatingPoint {
  "worklet";
  if (place !== "dock") return cornerPosition(geometry, place, keyboard, now);
  if (geometry.dock === null) return cornerPosition(geometry, "bottomRight", keyboard, now);
  const frame = dockFrame(geometry, geometry.dock, keyboard);
  return {
    x: frame.x + (frame.width - now.width) / 2,
    y: frame.y + frame.height - now.height,
  };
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

/**
 * Where a player let go goes: the corner cornerAfterRelease picks, or the dock for a pill held over the composer, or
 * thrown at it nearer its middle than a bottom corner. Asked with no velocity, this is where it would go from here.
 */
export function placeAfterRelease(
  geometry: FloatingGeometry,
  keyboard: number,
  release: {
    /** Where it rested before the drag, and how far the finger has gone since. */
    readonly from: FloatingPlace;
    readonly moved: FloatingPoint;
    readonly at: FloatingPoint;
    readonly fingerX: number;
    readonly velocity: FloatingPoint;
  },
): FloatingPlace {
  "worklet";
  const { at, moved, velocity } = release;
  const { dock } = geometry;
  if (dock === null) return cornerAfterRelease(geometry, keyboard, at, velocity);
  const carryX = velocity.x * THROW_SECONDS;
  const carryY = velocity.y * THROW_SECONDS;
  if (release.from === "dock" && Math.hypot(moved.x + carryX, moved.y + carryY) < UNDOCK_DISTANCE)
    return "dock";
  const pill = { ...geometry, size: FLOATING_PILL_SIZE };
  const half = FLOATING_PILL_SIZE.width / 2;
  const frame = dockFrame(geometry, dock, keyboard);
  const depth = frame.y + frame.height + NOW_PLAYING_CARD_GAP + DOCK_DEPTH;
  const over = (point: number) => {
    "worklet";
    return point > dock.left && point < dock.right;
  };
  const reaches = at.y + carryY + frame.height >= depth;
  if (at.y + frame.height >= depth && (over(at.x + half) || over(release.fingerX))) {
    if (reaches && Math.abs(carryX) < half) return "dock";
  } else if (reaches && over(at.x + carryX + half)) {
    const x = at.x + carryX;
    const offCorner = Math.min(
      Math.abs(x - cornerPosition(pill, "bottomLeft", keyboard).x),
      Math.abs(x - cornerPosition(pill, "bottomRight", keyboard).x),
    );
    if (Math.abs(x + half - (dock.left + dock.right) / 2) < offCorner) return "dock";
  }
  return cornerAfterRelease(pill, keyboard, at, velocity);
}

/** Whether at least a third of an inline player (its window frame) shows between the top and the bars at the foot. */
export function inlinePlayerOnScreen(
  frame: FloatingPoint & FloatingSize,
  window: FloatingSize,
  obstacles: ReadonlyArray<FloatingObstacle>,
  keyboard: number,
): boolean {
  if (!(frame.width > 0 && frame.height > 0)) return false;
  const foot = footUnder(0, obstacles, frame.x, frame.width, keyboard);
  const wide = Math.min(window.width, frame.x + frame.width) - Math.max(0, frame.x);
  const tall = Math.min(window.height - foot, frame.y + frame.height) - Math.max(0, frame.y);
  return wide > 0 && tall > 0 && (wide * tall) / (frame.width * frame.height) >= 1 / 3;
}
