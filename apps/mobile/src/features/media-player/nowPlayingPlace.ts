import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { Dimensions, Platform, useWindowDimensions } from "react-native";

/** Where the iPhone's now-playing pill rests: above the tab bar or composer, or under the title bar. Saved. */
export type NowPlayingPlace = "top" | "bottom";

interface Placement {
  /** Where it belongs; screens keep that place free. */
  readonly target: NowPlayingPlace;
  /** Where it is drawn: the place it left, until the drag or flick has brought it to the other. */
  readonly at: NowPlayingPlace;
}

const STORAGE_KEY = "t3-now-playing-place";
const BOTTOM: Placement = { target: "bottom", at: "bottom" };
// A phone on its side has no room for the title bar, the pill, the composer and something to read.
const MIN_WINDOW_HEIGHT = 500;

/** Only on iPhone: an iPad's video pill floats, and its audio bar stays put. */
export const nowPlayingMoves = Platform.OS === "ios" && !Platform.isPad;
const listeners = new Set<() => void>();
let placement: Placement | null = null;
let heldFits: boolean | null = null;

function notify() {
  for (const listener of listeners) listener();
}

function fits(height: number) {
  return height >= MIN_WINDOW_HEIGHT;
}

function read(): Placement {
  if (placement === null) {
    let stored: string | null = null;
    try {
      stored = Storage.getItemSync(STORAGE_KEY);
    } catch {
      stored = null;
    }
    placement = stored === "top" ? { target: "top", at: "top" } : BOTTOM;
  }
  return placement;
}

function change(next: Placement) {
  const { target, at } = read();
  if (target === next.target && at === next.at) return;
  placement = next;
  notify();
  if (target === next.target) return;
  try {
    Storage.setItemSync(STORAGE_KEY, next.target);
  } catch {
    // Kept for this session.
  }
}

/** The pill was let go towards `target`; it is drawn there once landNowPlaying says it arrived. */
export function sendNowPlaying(target: NowPlayingPlace) {
  change({ target, at: read().at });
}

export function landNowPlaying() {
  const { target } = read();
  change({ target, at: target });
}

export function moveNowPlaying(target: NowPlayingPlace) {
  change({ target, at: target });
}

/** While the pill's full-screen viewer is open, turning the phone must not move the pill: that would close the viewer. */
export function holdNowPlayingPlace() {
  heldFits = fits(Dimensions.get("window").height);
  notify();
  return () => {
    heldFits = null;
    notify();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The pill's placement on this device, now; `canMove` is false where it only fits at the bottom. */
export function useNowPlayingPlace(): Placement & { readonly canMove: boolean } {
  const { height } = useWindowDimensions();
  const saved = useSyncExternalStore(subscribe, read);
  const held = useSyncExternalStore(subscribe, () => heldFits);
  const canMove = nowPlayingMoves && (held ?? fits(height));
  return { ...(canMove ? saved : BOTTOM), canMove };
}
