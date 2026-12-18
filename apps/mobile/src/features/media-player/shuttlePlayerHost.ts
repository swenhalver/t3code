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

/** The video deck's padding and its buttons side by side; everything but speed is 36 pt wide whatever the text size. */
export function shuttleVideoDeckButtons(input: {
  readonly rotate: boolean;
  readonly fontScale: number;
}): number {
  return 16 + (input.rotate ? 7 : 6) * 36 + Math.max(40, speedWidth(input.fontScale));
}

/** "2.5×", the widest speed, in its button. */
const speedWidth = (fontScale: number) => 12 + 26 * fontScale;

/**
 * How a video deck `width` points wide fits its row without dropping or shrinking a button: the speeds side by side give
 * way to one button, then the length of the video goes, then the time moves up beside the seek line.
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
