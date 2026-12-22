import { requireOptionalNativeModule } from "expo";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";

import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { closeShuttlePosition, keepShuttlePosition, shuttleLeftAt } from "./shuttlePositions";
import { shuttlePlaybackChanged } from "./shuttlePositionSession";
import type { ShuttlePosition } from "./shuttlePositionStore";

/**
 * The Shuttle player's one native player (iOS, T3ShuttleEngine.swift): one AVPlayer plays the item, picture and sound,
 * and every Shuttle player on screen shows it while it is theirs, so screens and the app coming and going never stop it.
 * This module holds the shared audio session for it (another player taking it pauses this one) and keeps positions.
 */
export type ShuttleCommand =
  | "play"
  | "pause"
  | "seek"
  | "skip"
  | "rate"
  | "mute"
  | "loop"
  | "dark"
  | "stop";

export interface ShuttleEngineState {
  readonly key: string;
  readonly t: number;
  readonly d: number;
  readonly playing: boolean;
  readonly buffering: boolean;
  readonly rate: number;
  readonly muted: boolean;
  readonly loop: boolean;
  readonly dark: boolean;
  readonly ended: boolean;
  readonly error: boolean;
  readonly width: number;
  readonly height: number;
}

export interface ShuttleLoadInfo {
  readonly url: string;
  readonly title: string;
  readonly kind: "video" | "audio";
  readonly t: number;
  readonly rate?: number;
  readonly play: boolean;
  readonly dark: boolean;
  readonly skip: number;
  /** The file across re-signed URLs, for its saved position. */
  readonly identity: string | null;
}

interface EngineModule {
  shuttleLoad(key: string, info: Record<string, unknown>): Promise<void>;
  shuttleCommand(key: string, name: ShuttleCommand, value: number): Promise<void>;
  shuttleSetSkip(seconds: number): Promise<void>;
  shuttleState(): Promise<Record<string, unknown> | null>;
  addListener(
    name: "shuttleEngine",
    listener: (event: Record<string, unknown>) => void,
  ): {
    remove(): void;
  };
}

const native =
  Platform.OS === "ios" ? requireOptionalNativeModule<EngineModule>("T3NativeControls") : null;

/** Whether this build has the native player (iOS); elsewhere media falls back to the platform's own players. */
export const shuttleEngineSupported = typeof native?.shuttleLoad === "function";

let state: ShuttleEngineState | null = null;
const identities = new Map<string, string | null>();
const listeners = new Set<() => void>();
let token: ReturnType<typeof acquireAudioSession> | null = null;
let counted = false;

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

function parse(event: Record<string, unknown>): ShuttleEngineState | null {
  if (typeof event.key !== "string" || event.stopped === true) return null;
  return {
    key: event.key,
    t: Math.max(0, num(event.t)),
    d: Math.max(0, num(event.d)),
    playing: event.playing === true,
    buffering: event.buffering === true,
    rate: num(event.rate) || 1,
    muted: event.muted === true,
    loop: event.loop === true,
    dark: event.dark === true,
    ended: event.ended === true,
    error: event.error === true,
    width: num(event.width),
    height: num(event.height),
  };
}

// Kept through a seek, a load or a brief pause, so the session is not dropped under a film about to play.
const RELEASE_DELAY_MS = 1500;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
/** A load asked to play and has not started yet (it may buffer for a while): the session stays held. */
let starting = false;

function holdSession(playing: boolean, key: string | null) {
  if (counted !== playing) {
    counted = playing;
    shuttlePlaybackChanged(playing);
  }
  clearTimeout(releaseTimer);
  if (!playing) {
    releaseTimer = setTimeout(() => {
      if (state?.playing === true || (starting && state?.error !== true)) {
        holdSession(false, key);
        return;
      }
      const held = token;
      token = null;
      if (held) void releaseAudioSession(held).catch(() => {});
    }, RELEASE_DELAY_MS);
    return;
  }
  if (token && isAudioSessionOwner(token)) return;
  const next = acquireAudioSession("playback", () => {
    // Another player took the sound: one item at a time.
    token = null;
    const current = state?.key ?? key;
    if (current) command(current, "pause");
  });
  if (!isAudioSessionOwner(next)) {
    if (key) command(key, "pause");
    return;
  }
  token = next;
  // Nothing else in the app plays media while this does, so the session need not mix: the lock screen and Control
  // Center show it.
  void activateAudioSession(next, { backgroundPlayback: true }).catch(() => {});
}

function receive(event: Record<string, unknown>) {
  const previous = state;
  const next = parse(event);
  if (next === null && typeof event.key === "string" && previous?.key !== event.key) return;
  state = next;
  if (next === null || next.playing || next.error || next.ended) starting = false;
  if (next !== null) keepShuttlePosition(identities.get(next.key) ?? null, next.t, next.d);
  if (previous?.playing !== next?.playing || previous?.key !== next?.key) {
    holdSession(next?.playing === true, next?.key ?? null);
  }
  for (const listener of listeners) listener();
}

if (shuttleEngineSupported) {
  native?.addListener("shuttleEngine", receive);
  void native
    ?.shuttleState()
    .then((body) => {
      if (body && state === null) receive(body);
    })
    .catch(() => {});
}

/** Plays `key` (loading it first unless it is the item already playing), or loads it paused. */
export function shuttleLoad(key: string, info: ShuttleLoadInfo) {
  identities.set(key, info.identity);
  const { identity: _identity, ...rest } = info;
  if (info.play) {
    starting = true;
    holdSession(true, key);
  }
  void native?.shuttleLoad(key, rest).catch(() => {});
}

export function command(key: string, name: ShuttleCommand, value = 0) {
  if (name === "play" && state?.key === key) holdSession(true, key);
  if (name === "pause" || name === "stop") starting = false;
  void native?.shuttleCommand(key, name, value).catch(() => {});
}

export function shuttleSetSkip(seconds: number) {
  void native?.shuttleSetSkip(seconds).catch(() => {});
}

/**
 * Stops `key` and unloads it, clearing the lock screen, but keeps where it was, so playing it again resumes there
 * (the now-playing bar's close, as on the Mac).
 */
export function shuttleClose(key: string) {
  if (state?.key === key) closeShuttlePosition(identities.get(key) ?? null, state.t, state.d);
  command(key, "stop");
}

export function shuttleCurrentKey(): string | null {
  return state?.key ?? null;
}

export function shuttleEngineState(): ShuttleEngineState | null {
  return state;
}

export function subscribeShuttleEngine(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const followNothing = () => () => {};

/**
 * The engine's state while `key` is its item; null otherwise (and for no key). With `follow` false it stays as last
 * rendered instead of rendering on every tick of the clock.
 */
export function useShuttleEngine(key: string | null, follow = true): ShuttleEngineState | null {
  return useSyncExternalStore(follow ? subscribeShuttleEngine : followNothing, () =>
    key !== null && state?.key === key ? state : null,
  );
}

/** The shape (width / height) of the picture of `key` while it is the engine's item; null until known. */
export function useShuttleAspect(key: string): number | null {
  return useSyncExternalStore(subscribeShuttleEngine, () =>
    state?.key === key && state.width > 0 && state.height > 0 ? state.width / state.height : null,
  );
}

/**
 * Where `key`'s file was left while the engine holds another one, or none; null at its start. Without `identity`, the
 * one it last loaded with. Null too while the same file plays under another key, whose clock would redraw this one.
 */
export function useShuttleLeftAt(key: string, identity?: string | null): ShuttlePosition | null {
  return useSyncExternalStore(subscribeShuttleEngine, () => {
    const file = identity ?? identities.get(key) ?? null;
    if (state !== null && (state.key === key || identities.get(state.key) === file)) return null;
    return shuttleLeftAt(file);
  });
}
