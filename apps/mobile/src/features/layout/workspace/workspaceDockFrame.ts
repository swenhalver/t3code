import { useSyncExternalStore } from "react";

/** Where the floating tab bar's glass capsule sits in the window, and how far right compose reaches. */
export interface WorkspaceDockFrame {
  readonly left: number;
  readonly top: number;
  readonly height: number;
  /** The trailing edge of compose, or of the capsule when compose is gone. */
  readonly right: number;
  readonly windowWidth: number;
  readonly windowHeight: number;
}

let frame: WorkspaceDockFrame | null = null;
const listeners = new Set<() => void>();

export function publishWorkspaceDockFrame(next: WorkspaceDockFrame | null) {
  if (frame === next) return;
  frame = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The window-level tab bar's frame while it's shown (iOS floating tabs), else null. */
export function useWorkspaceDockFrame(): WorkspaceDockFrame | null {
  return useSyncExternalStore(subscribe, () => frame);
}
