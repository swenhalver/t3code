/**
 * The now-playing bar's rules, as on the Mac: it shows whatever the native player holds (playing, or paused but not
 * closed with ×) on every screen, its source's own thread included, where the source's player and the bar show the
 * same playback.
 */
interface NowPlayingTarget {
  readonly key: string;
  readonly threadId: string;
}

/** A thread's player started `next`: it becomes the bar's item while the native player holds it. */
export function nowPlayingAfterStart<T extends NowPlayingTarget>(
  current: T | null,
  next: T,
  engineKey: string | null,
): T | null {
  return engineKey === next.key ? next : current;
}

/** The native player changed: the item goes once the player holds something else or nothing (×, another file). */
export function nowPlayingAfterEngine<T extends NowPlayingTarget>(
  current: T | null,
  engineKey: string | null,
): T | null {
  return current !== null && engineKey !== current.key ? null : current;
}

/**
 * What tapping the bar's title does on a screen for `hereThreadId` (null: no thread): in the source's own thread it
 * scrolls to the source; anywhere else it opens that thread at the source.
 */
export function nowPlayingTitleAction(
  item: NowPlayingTarget,
  hereThreadId: string | null,
): "scroll" | "open" {
  return item.threadId === hereThreadId ? "scroll" : "open";
}
