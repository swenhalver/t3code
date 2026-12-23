/**
 * The origin of the player's former web page, whose WebView storage held its Skip length and Dark mode until the app
 * kept them itself (see ShuttleDarkCarryOver).
 */
export const SHUTTLE_PLAYER_ORIGIN = "http://t3-shuttle-player.invalid/";

export type ShuttlePlayerKind = "video" | "audio";

/** Where dark mode is saved: one setting per T3 project, or per thread for scratch threads (as on the desktop). */
export interface ShuttleDarkScope {
  readonly key: string;
  readonly scope: "project" | "thread" | "other";
}

export interface ShuttleThreadScope {
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly projectIsScratch: boolean;
  /** Names for the now-playing bar when this thread's media plays on elsewhere. */
  readonly threadTitle?: string;
  readonly projectTitle?: string | null;
}

export const SHUTTLE_DARK_PREFIX = "t3-shuttle-dark:";

export function shuttleDarkScope(scope: ShuttleThreadScope | null): ShuttleDarkScope {
  if (scope === null) return { key: `${SHUTTLE_DARK_PREFIX}other`, scope: "other" };
  if (scope.projectId !== null && !scope.projectIsScratch) {
    return {
      key: `${SHUTTLE_DARK_PREFIX}project:${scope.environmentId}:${scope.projectId}`,
      scope: "project",
    };
  }
  if (scope.threadId !== null) {
    return {
      key: `${SHUTTLE_DARK_PREFIX}thread:${scope.environmentId}:${scope.threadId}`,
      scope: "thread",
    };
  }
  return { key: `${SHUTTLE_DARK_PREFIX}other`, scope: "other" };
}

/** Deck heights before the deck is measured (a phone-width player at the default text size). */
export const SHUTTLE_DEFAULT_DECK = { video: 82, audio: 86 } as const;

/**
 * The room the video deck keeps for its padding and buttons before it places the time: 36 pt for each button but speed,
 * whatever the text size. They are drawn about 31 pt wide.
 */
export function shuttleVideoDeckButtons(input: {
  readonly rotate: boolean;
  readonly fontScale: number;
}): number {
  return 16 + (input.rotate ? 8 : 7) * 36 + Math.max(40, speedWidth(input.fontScale));
}

/** "2.5×", the widest speed, in its button. */
const speedWidth = (fontScale: number) => 12 + 26 * fontScale;

/**
 * The narrowest a video's card gets in a column: a 9:16 video at its full height fills it, without black bars. The deck's
 * seven icon buttons just fit; beside a wider speed they slim evenly by under a point.
 */
export const shuttleVideoCardLeast = (fontScale: number) =>
  16 + 6 * 36 + Math.max(40, speedWidth(fontScale));

/**
 * How a video deck `width` points wide fits its row without dropping a button: the speeds side by side give way to one
 * button, then the length of the video goes, then the time moves up beside the seek line.
 */
export function shuttleVideoDeckLayout(input: {
  readonly width: number;
  /** The video's length as the deck writes it; the time played is never wider. */
  readonly length: string;
  readonly rotate: boolean;
  readonly fontScale: number;
}): { readonly pills: boolean; readonly time: "full" | "elapsed" | "seekLine" } {
  const { width, length, fontScale } = input;
  const buttons = shuttleVideoDeckButtons(input);
  const colons = length.split(":").length - 1;
  // The font's widest digit, colon and " / " at 13 pt, and the gap before the time.
  const elapsed = ((length.length - colons) * 9 + colons * 3) * fontScale;
  const full = 4 + elapsed * 2 + 12 * fontScale;
  const speeds = 6 * Math.max(36, speedWidth(fontScale)) + 10;
  if (width >= buttons - Math.max(40, speedWidth(fontScale)) + speeds + full) {
    return { pills: true, time: "full" };
  }
  if (width >= buttons + full) return { pills: false, time: "full" };
  return { pills: false, time: width >= buttons + 4 + elapsed ? "elapsed" : "seekLine" };
}

/** The smallest round button a finger hits without aiming. */
const LEAST_DISC = 44;
const LEAST_GAP = 8;

/**
 * The round buttons over the picture (back, play, forward): at full size they are 224 pt wide. On a narrower picture
 * they close up and shrink to 44 pt, over its black bars if need be, and only an area too small for that makes them
 * smaller still.
 */
export function shuttleCenterRowFit(input: {
  /** The area they lie in, black bars included. */
  readonly width: number;
  readonly height: number;
  /** The picture's shape (16:9 until known). */
  readonly aspect: number | null;
}): {
  readonly play: number;
  readonly skip: number;
  readonly gap: number;
  readonly glyph: number;
} {
  const { width, height } = input;
  const least = 3 * LEAST_DISC + 2 * LEAST_GAP;
  const picture = Math.min(width, height * (input.aspect ?? 16 / 9));
  const grow = Math.min(1, Math.max(0, (picture - 16 - least) / 76));
  const play = LEAST_DISC + 20 * grow;
  const shrink = Math.min(1, width / least, height / play);
  return {
    play: Math.floor(play * shrink),
    skip: Math.floor((LEAST_DISC + 8 * grow) * shrink),
    gap: Math.floor((LEAST_GAP + 20 * grow) * shrink),
    glyph: Math.floor((20 + 8 * grow) * shrink),
  };
}

/** Full screen upright: the picture and the deck right under it, centred together between the title bar and the edge. */
export function shuttleUprightPicture(input: {
  readonly screen: { readonly width: number; readonly height: number };
  /** Kept free: the title bar, the home indicator, and the margins at the sides. */
  readonly top: number;
  readonly bottom: number;
  readonly side: number;
  readonly deckHeight: number;
  readonly aspect: number | null;
}): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
} {
  const width = Math.max(0, input.screen.width - 2 * input.side);
  const room = input.screen.height - input.top - input.bottom - input.deckHeight;
  const height = Math.round(Math.max(0, Math.min(width / (input.aspect ?? 16 / 9), room)));
  return { left: input.side, top: input.top + Math.round((room - height) / 2), width, height };
}
