/**
 * The now-playing bar's rules, as on the Mac: it shows whatever the native player holds (playing, or paused but not
 * closed) on every screen, its source's own thread included, whichever player opened it: one in a chat, the
 * full-screen viewer a link opens, or the file viewer.
 */
export interface NowPlayingTarget {
  readonly key: string;
  /** Null for media opened outside a thread (a pull request, a new task's draft). */
  readonly threadId: string | null;
  readonly messageId: string | null;
}

/** `next` is about to play. The same file opened again from a place that knows no message keeps the one it had. */
export function nowPlayingNamed<T extends NowPlayingTarget>(current: T | null, next: T): T {
  return current !== null &&
    current.key === next.key &&
    current.threadId === next.threadId &&
    next.messageId === null
    ? { ...next, messageId: current.messageId }
    : next;
}

/**
 * The bar's item once the native player holds `engineKey` (null: nothing). `named` is the file last loaded into it;
 * until the player has taken that one, the bar keeps what it shows.
 */
export function nowPlayingAfterEngine<T extends NowPlayingTarget>(
  current: T | null,
  named: T | null,
  engineKey: string | null,
): T | null {
  if (engineKey === null) return null;
  if (named?.key === engineKey) return named;
  return current?.key === engineKey ? current : null;
}

/**
 * What tapping the bar's title does on a screen for `hereThreadId` (null: no thread): in the source's own thread it
 * scrolls to the source; anywhere else it opens that thread at the source. Media from no thread opens full screen.
 */
export function nowPlayingTitleAction(
  item: NowPlayingTarget,
  hereThreadId: string | null,
): "scroll" | "open" | "fullscreen" {
  if (item.threadId === null) return "fullscreen";
  return item.threadId === hereThreadId ? "scroll" : "open";
}

/**
 * How a player that starts by itself gets going. A file already playing carries on without a gap. The full-screen
 * viewer, opened by a tap on the file, also starts a paused one, loading it again so a file replaced since is the
 * one that plays; an inline player that comes back (its row scrolled in) leaves it paused.
 */
export function playerStart(
  engine: { readonly key: string; readonly playing: boolean } | null,
  key: string,
  viewer: boolean,
): "load" | "reload" | "keep" {
  if (engine?.key !== key) return "load";
  return viewer && !engine.playing ? "reload" : "keep";
}

/** The bar's height, the gap it keeps above the tab bar or composer, and how far it sits in from the composer's sides. */
export const NOW_PLAYING_CARD_HEIGHT = 70;
export const NOW_PLAYING_CARD_GAP = 8;
export const NOW_PLAYING_COMPOSER_INSET = 12;
/** What a screen's content keeps free under the title bar while the bar is there. */
export const NOW_PLAYING_TOP_SPACE = NOW_PLAYING_CARD_HEIGHT + 2 * NOW_PLAYING_CARD_GAP;
