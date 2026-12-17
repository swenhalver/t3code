import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";

/**
 * The Shuttle player's Skip setting: whole seconds (1–99) that its back and forward buttons, double-taps on the
 * picture's sides and the lock screen's skip buttons jump. Saved under the same key and shape as the player page kept
 * it (carried over from its storage once, see ShuttleDarkCarryOver).
 */
export const SHUTTLE_SETTINGS_KEY = "t3-shuttle-settings";
export const SKIP_MIN = 1;
export const SKIP_MAX = 99;
export const SKIP_DEFAULT = 5;

let skip: number | null = null;
const listeners = new Set<() => void>();

export function normalizeShuttleSkip(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SKIP_MIN &&
    value <= SKIP_MAX
    ? value
    : null;
}

function parseSettings(text: string | null): number | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null
      ? normalizeShuttleSkip((value as { skip?: unknown }).skip)
      : null;
  } catch {
    return null;
  }
}

export function readShuttleSkip(): number {
  if (skip === null) {
    let stored: string | null = null;
    try {
      stored = Storage.getItemSync(SHUTTLE_SETTINGS_KEY);
    } catch {
      stored = null;
    }
    skip = parseSettings(stored) ?? SKIP_DEFAULT;
  }
  return skip;
}

/** Whether a Skip length has been saved in the app (the page's own is carried over only when none has). */
export function hasSavedShuttleSkip(): boolean {
  try {
    return parseSettings(Storage.getItemSync(SHUTTLE_SETTINGS_KEY)) !== null;
  } catch {
    return true;
  }
}

/** The page's stored settings JSON, carried over once. */
export function carryOverShuttleSettings(text: string | null) {
  const value = parseSettings(text);
  if (value !== null && !hasSavedShuttleSkip()) saveShuttleSkip(value);
}

export function saveShuttleSkip(value: number) {
  const next = normalizeShuttleSkip(value);
  if (next === null || next === readShuttleSkip()) return;
  skip = next;
  try {
    Storage.setItemSync(SHUTTLE_SETTINGS_KEY, JSON.stringify({ skip: next }));
  } catch {
    // Kept for this session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useShuttleSkip(): number {
  return useSyncExternalStore(subscribe, readShuttleSkip);
}
