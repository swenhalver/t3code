import { nowPlayingAfterEngine, nowPlayingNamed, type NowPlayingTarget } from "./nowPlayingState";

/** The native player, as far as the now-playing bar needs it (shuttleEngine). */
interface NowPlayingEngine {
  readonly currentKey: () => string | null;
  /** Stops and unloads `key`, keeping its position. */
  readonly close: (key: string) => void;
  readonly subscribe: (listener: () => void) => unknown;
}

/** Names what the native player holds for the now-playing bar: see nowPlayingState for the rules. */
export function createNowPlayingStore<T extends NowPlayingTarget>(engine: NowPlayingEngine) {
  let item: T | null = null;
  /** The file last loaded into the player, which may not have taken it yet. */
  let named: T | null = null;
  const listeners = new Set<() => void>();
  const show = (next: T | null) => {
    if (next === item) return;
    item = next;
    for (const listener of listeners) listener();
  };
  const follow = () => show(nowPlayingAfterEngine(item, named, engine.currentKey()));
  engine.subscribe(follow);
  return {
    item: () => item,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /**
     * Every player names its file as it loads or plays it, so the bar shows whatever the native player holds, until it
     * is closed or replaced: no player can be left holding a file without the bar.
     */
    name: (next: T) => {
      named = nowPlayingNamed(item, next);
      follow();
    },
    /**
     * The one close, for the bar's × and the full-screen viewer's: stops `key`, hides the bar and clears the lock
     * screen. Its position is kept, so playing it again resumes there.
     */
    close: (key: string) => {
      engine.close(key);
      if (named?.key === key) named = null;
      if (item?.key === key) show(null);
    },
  };
}

/**
 * The full-screen viewer's ways out. × closes the player like the bar's ×; minimize and a swipe down only leave the
 * viewer, so the file plays on (or stays paused) in the bar.
 */
export function viewerExits(input: {
  readonly key: string;
  readonly closePlayer: (key: string) => void;
  readonly onExit: () => void;
}) {
  return {
    close: () => {
      input.closePlayer(input.key);
      input.onExit();
    },
    minimize: () => input.onExit(),
  };
}
