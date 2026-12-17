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

/**
 * Media that keeps playing after its thread is left. The app's one native player (shuttleEngine) simply plays on; this
 * names what it plays for the now-playing bar, which shows it on other screens. Going back to the thread, its player
 * shows the same playback again and the bar goes.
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
let openThread: ((item: NowPlayingItem) => void) | null = null;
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
  if (item !== null && shuttleCurrentKey() !== item.key) clearNowPlaying();
});

/** A thread's player was playing when its screen was left: the bar shows it while it plays on. */
export function handOffNowPlaying(next: NowPlayingItem) {
  if (shuttleCurrentKey() !== next.key) return;
  item = next;
  emit();
}

/** The player for `key` in `threadId` is on screen again: the bar goes. Returns whether it was the bar's item. */
export function adoptNowPlaying(key: string, threadId: string | null): boolean {
  if (item === null || item.key !== key || item.threadId !== threadId) return false;
  clearNowPlaying();
  return true;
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

export function openNowPlayingThread() {
  if (item !== null) openThread?.(item);
}

function clearNowPlaying() {
  if (item === null) return;
  item = null;
  emit();
}

/** The bar opens the item's thread at its message through `navigate` (the app's router lives outside the feature). */
export function installNowPlayingNavigation(navigate: (href: string) => void) {
  const open = (next: NowPlayingItem) => {
    if (next.messageId !== null) {
      requestThreadMessageJump(
        scopedThreadKey(EnvironmentId.make(next.environmentId), ThreadId.make(next.threadId)),
        MessageId.make(next.messageId),
      );
    }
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
