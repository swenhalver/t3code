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
 * The size of a player laid out in a column: the picture at the video's shape (16:9 until known) with the
 * deck under it, as wide as the column allows; a tall picture is held to `maxPictureHeight` and narrows instead. Audio
 * is the deck alone. `extra` is room an open speed menu or settings panel takes below the deck.
 */
export function shuttleIntrinsicSize(input: {
  readonly kind: ShuttlePlayerKind;
  readonly availableWidth: number;
  readonly aspect: number | null;
  readonly deck: number;
  readonly extra: number;
  readonly maxPictureHeight: number;
}): { readonly width: number; readonly height: number } {
  const width = Math.max(0, input.availableWidth);
  if (input.kind === "audio") return { width, height: Math.ceil(input.deck + input.extra) };
  const aspect = input.aspect ?? 16 / 9;
  const picture = Math.min(width / aspect, Math.max(0, input.maxPictureHeight));
  return {
    width: Math.floor(Math.min(width, picture * aspect)),
    height: Math.ceil(picture + input.deck + input.extra),
  };
}
