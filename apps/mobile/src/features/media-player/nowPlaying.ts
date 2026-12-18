import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { requestThreadMessageJump } from "../threads/threadMessageJump";

import {
  command,
  shuttleCurrentKey,
  shuttleEngineState,
  shuttleClose,
  subscribeShuttleEngine,
  useShuttleEngine,
} from "./shuttleEngine";
import type { ShuttlePlayerKind, ShuttleThreadScope } from "./shuttlePlayerHost";
import { nowPlayingTitleAction } from "./nowPlayingState";
import { createNowPlayingStore } from "./nowPlayingStore";

/**
 * What the app's one native player (shuttleEngine) holds, named for the now-playing bar. The bar shows it on every
 * screen while the player holds it, playing or paused, until × closes it or another file takes the player (see
 * nowPlayingState). In its own thread the source's player and the bar show the same playback.
 */
export interface NowPlayingItem {
  /** The engine's key for the file (see ShuttlePlayer's cacheKey). */
  readonly key: string;
  readonly uri: string;
  readonly kind: ShuttlePlayerKind;
  readonly title: string;
  readonly environmentId: string | null;
  /** Null for media opened outside a thread (a pull request, a new task's draft). */
  readonly threadId: string | null;
  readonly threadTitle: string | null;
  readonly projectTitle: string | null;
  /** The chat message holding the player, so the thread opens scrolled to it. */
  readonly messageId: string | null;
  /** The thread's player scope, so the card's full-screen player keeps its Dark mode. */
  readonly scope: ShuttleThreadScope | null;
}

export interface NowPlayingProgress {
  readonly t: number;
  readonly d: number | null;
  readonly playing: boolean;
}

const store = createNowPlayingStore<NowPlayingItem>({
  currentKey: shuttleCurrentKey,
  close: shuttleClose,
  subscribe: subscribeShuttleEngine,
});
let openThread: ((item: NowPlayingItem, scrollOnly: boolean) => void) | null = null;

export const nameNowPlaying = store.name;
export const closeNowPlaying = store.close;
export const nowPlayingItem = store.item;

export function toggleNowPlaying() {
  const item = store.item();
  if (item === null) return;
  command(item.key, shuttleEngineState()?.playing === true ? "pause" : "play");
}

/** The bar's title on a screen for `hereThreadId`: scrolls to the source in its own thread, else opens that thread. */
export function openNowPlayingThread(hereThreadId: string | null) {
  const item = store.item();
  if (item !== null) openThread?.(item, nowPlayingTitleAction(item, hereThreadId) === "scroll");
}

/**
 * The bar opens the item's thread at its message through `navigate` (the app's router lives outside the feature), or
 * in that thread only scrolls to the message.
 */
export function installNowPlayingNavigation(navigate: (href: string) => void) {
  const open = (next: NowPlayingItem, scrollOnly: boolean) => {
    if (next.environmentId === null || next.threadId === null) return;
    if (next.messageId !== null) {
      requestThreadMessageJump(
        scopedThreadKey(EnvironmentId.make(next.environmentId), ThreadId.make(next.threadId)),
        MessageId.make(next.messageId),
      );
    }
    if (scrollOnly) return;
    navigate(
      `/threads/${encodeURIComponent(next.environmentId)}/${encodeURIComponent(next.threadId)}`,
    );
  };
  openThread = open;
  return () => {
    if (openThread === open) openThread = null;
  };
}

export function useNowPlaying(): NowPlayingItem | null {
  return useSyncExternalStore(store.subscribe, store.item);
}

/** Whether the current item plays, without a render for every tick of its clock. */
export function useNowPlayingIsPlaying(): boolean {
  return useSyncExternalStore(subscribeShuttleEngine, () => shuttleEngineState()?.playing === true);
}

/** Whether it is meant to play but waits for data, as just after a seek to a part that isn't loaded. */
export function useNowPlayingIsBuffering(): boolean {
  return useSyncExternalStore(subscribeShuttleEngine, () => {
    const state = shuttleEngineState();
    return state !== null && state.playing && state.buffering;
  });
}

/** The current video's width over its height; null until it has loaded. */
export function useNowPlayingAspect(): number | null {
  return useSyncExternalStore(subscribeShuttleEngine, () => {
    const state = shuttleEngineState();
    return state !== null && state.width > 0 && state.height > 0
      ? state.width / state.height
      : null;
  });
}

/** Renders on every tick of the clock unless `follow` is false (see useShuttleEngine). */
export function useNowPlayingProgress(follow = true): NowPlayingProgress {
  const current = useNowPlaying();
  const state = useShuttleEngine(current?.key ?? null, follow);
  return state === null
    ? { t: 0, d: null, playing: false }
    : { t: state.t, d: state.d > 0 ? state.d : null, playing: state.playing };
}
