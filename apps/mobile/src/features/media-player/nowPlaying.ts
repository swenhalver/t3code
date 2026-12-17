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
import {
  nowPlayingAfterEngine,
  nowPlayingAfterStart,
  nowPlayingTitleAction,
} from "./nowPlayingState";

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
  readonly environmentId: string;
  readonly threadId: string;
  readonly threadTitle: string | null;
  readonly projectTitle: string | null;
  /** The chat message holding the player, so the thread opens scrolled to it. */
  readonly messageId: string | null;
  /** The thread's player scope, so the card's full-screen player keeps its Dark mode. */
  readonly scope: ShuttleThreadScope;
}

export interface NowPlayingProgress {
  readonly t: number;
  readonly d: number | null;
  readonly playing: boolean;
}

let item: NowPlayingItem | null = null;
let openThread: ((item: NowPlayingItem, scrollOnly: boolean) => void) | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Another item took the player, or it stopped: the bar goes.
subscribeShuttleEngine(() => {
  if (nowPlayingAfterEngine(item, shuttleCurrentKey()) === null) clearNowPlaying();
});

/** A thread's player started playing `next`: the bar shows it, on every screen, until it is closed or replaced. */
export function showNowPlaying(next: NowPlayingItem) {
  const shown = nowPlayingAfterStart(item, next, shuttleCurrentKey());
  if (shown === item) return;
  item = shown;
  emit();
}

/** Stops it, hides the bar and clears the lock screen; its position is kept, so playing it again resumes there. */
export function closeNowPlaying() {
  if (item !== null) shuttleClose(item.key);
  clearNowPlaying();
}

export function toggleNowPlaying() {
  if (item === null) return;
  command(item.key, shuttleEngineState()?.playing === true ? "pause" : "play");
}

/** The bar's title on a screen for `hereThreadId`: scrolls to the source in its own thread, else opens that thread. */
export function openNowPlayingThread(hereThreadId: string | null) {
  if (item !== null) openThread?.(item, nowPlayingTitleAction(item, hereThreadId) === "scroll");
}

function clearNowPlaying() {
  if (item === null) return;
  item = null;
  emit();
}

/**
 * The bar opens the item's thread at its message through `navigate` (the app's router lives outside the feature), or
 * in that thread only scrolls to the message.
 */
export function installNowPlayingNavigation(navigate: (href: string) => void) {
  const open = (next: NowPlayingItem, scrollOnly: boolean) => {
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

export function nowPlayingItem(): NowPlayingItem | null {
  return item;
}

export function useNowPlaying(): NowPlayingItem | null {
  return useSyncExternalStore(subscribe, () => item);
}

export function useNowPlayingProgress(): NowPlayingProgress {
  const current = useNowPlaying();
  const state = useShuttleEngine(current?.key ?? null);
  return state === null
    ? { t: 0, d: null, playing: false }
    : { t: state.t, d: state.d > 0 ? state.d : null, playing: state.playing };
}
