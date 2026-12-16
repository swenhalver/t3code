import Storage from "expo-sqlite/kv-store";
import { useContext, useSyncExternalStore } from "react";

import { ShuttleThreadScopeContext } from "./shuttleThreadScope";
import { shuttleDarkScope } from "./shuttlePlayerHost";

/**
 * Dark mode per scope (T3 project, or scratch thread) as the app last saw it, so video thumbnails can be inverted like
 * the player's picture before any player opens. The player page keeps its own copy in the WebView's localStorage under
 * the same key; whichever side changes it tells the other (see ShuttlePlayer).
 */
const known = new Map<string, boolean>();
const listeners = new Set<() => void>();

/** The saved value, or null when no player in this scope has reported one yet. */
export function readShuttleDark(key: string): boolean | null {
  if (!known.has(key)) {
    let stored: string | null = null;
    try {
      stored = Storage.getItemSync(key);
    } catch {
      stored = null;
    }
    if (stored === null) return null;
    known.set(key, stored === "1");
  }
  return known.get(key) ?? null;
}

export function saveShuttleDark(key: string, on: boolean) {
  if (known.get(key) === on) return;
  known.set(key, on);
  try {
    Storage.setItemSync(key, on ? "1" : "0");
  } catch {
    // Kept for this session; the page still has its own copy.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Dark mode for the thread on screen (false outside a thread). */
export function useShuttleThreadDark(): boolean {
  const scope = useContext(ShuttleThreadScopeContext);
  const key = scope === null ? null : shuttleDarkScope(scope).key;
  return useSyncExternalStore(subscribe, () =>
    key === null ? false : readShuttleDark(key) === true,
  );
}

export function useShuttleDark(key: string): boolean | null {
  return useSyncExternalStore(subscribe, () => readShuttleDark(key));
}
