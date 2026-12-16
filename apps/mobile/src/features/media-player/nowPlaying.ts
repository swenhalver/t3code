import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { requestThreadMessageJump } from "../threads/threadMessageJump";

import type { ShuttleFilmState, ShuttlePlayerKind } from "./shuttlePlayerHost";

/**
 * Media that keeps playing after its thread is left: the thread's player hands it here, a hidden player at the app's
 * root carries the sound on, and the now-playing bar shows it. Going back to the thread hands it back to the inline
 * player, which carries on from where the sound is.
 */
export interface NowPlayingItem {
  /** The file's cache key (see ShuttlePlayer's cacheKey): the inline player that takes it back has the same one. */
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
  readonly resolveUri?: () => Promise<string | null>;
  readonly start: ShuttleFilmState;
}

export interface NowPlayingProgress {
  readonly t: number;
  readonly d: number | null;
  readonly playing: boolean;
}

type Command = "play" | "pause" | "forget";

let item: NowPlayingItem | null = null;
let progress: NowPlayingProgress = { t: 0, d: null, playing: false };
let latest: ShuttleFilmState | null = null;
let send: ((command: Command) => void) | null = null;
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

/** A thread's player was playing when its screen was left: its sound carries on from `item.start`. */
export function handOffNowPlaying(next: NowPlayingItem) {
  item = next;
  latest = next.start;
  progress = { t: next.start.t, d: null, playing: next.start.playing };
  emit();
}

/** Where the media is if the inline player for `key` in `threadId` is the one to take it back. */
export function peekNowPlaying(key: string, threadId: string | null): ShuttleFilmState | null {
  if (item === null || item.key !== key || item.threadId !== threadId) return null;
  return latest ?? item.start;
}

/**
 * The inline player for `key` in `threadId` takes the media back: returns where it is and ends the hand-off, or
 * null when this player is not the one playing on.
 */
export function adoptNowPlaying(key: string, threadId: string | null): ShuttleFilmState | null {
  const state = peekNowPlaying(key, threadId);
  if (state === null) return null;
  send?.("pause");
  clearNowPlaying();
  return state;
}

/** Stops it, hides the bar and forgets where it was. */
export function closeNowPlaying() {
  send?.("forget");
  clearNowPlaying();
}

export function toggleNowPlaying() {
  send?.(progress.playing ? "pause" : "play");
}

export function openNowPlayingThread() {
  if (item !== null) openThread?.(item);
}

function clearNowPlaying() {
  item = null;
  latest = null;
  progress = { t: 0, d: null, playing: false };
  emit();
}

/** The root player reports where the sound is. */
export function reportNowPlaying(state: ShuttleFilmState & { readonly d?: number | null }) {
  if (item === null) return;
  latest = { t: state.t, rate: state.rate, playing: state.playing };
  progress = { t: state.t, d: state.d ?? progress.d, playing: state.playing };
  emit();
}

export function reportNowPlayingPlaying(playing: boolean) {
  if (item === null || progress.playing === playing) return;
  progress = { ...progress, playing };
  if (latest) latest = { ...latest, playing };
  emit();
}

/** The root player's controls, while it is mounted. */
export function connectNowPlayingPlayer(commands: ((command: Command) => void) | null) {
  send = commands;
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
  return useSyncExternalStore(subscribe, () => progress);
}
