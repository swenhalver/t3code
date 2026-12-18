import type { FloatingObstacle } from "./floatingPlayerGeometry";

/** What the screens tell the floating player, which is mounted above them all. */
export interface FloatingPlayerSurroundings {
  /** The bars at the window's foot that it rests above. */
  readonly obstacles: ReadonlyArray<FloatingObstacle>;
  /** The videos whose inline player shows on screen now. */
  readonly inline: ReadonlyArray<string>;
  /** The pill is docked: threads keep the now-playing bar's place above their composer free for it. */
  readonly docked: boolean;
}

const obstacles = new Map<string, FloatingObstacle>();
const inline = new Map<string, string>();
const listeners = new Set<() => void>();
let docked = false;
let snapshot: FloatingPlayerSurroundings = { obstacles: [], inline: [], docked };

function changed() {
  snapshot = { obstacles: [...obstacles.values()], inline: [...inline.values()], docked };
  for (const listener of listeners) listener();
}

/** `id` is one mounted bar; null once it is gone or covered. */
export function setFloatingObstacle(id: string, next: FloatingObstacle | null) {
  const current = obstacles.get(id);
  if (next === null) {
    if (obstacles.delete(id)) changed();
    return;
  }
  if (
    current?.left === next.left &&
    current.right === next.right &&
    current.height === next.height &&
    current.keyboardOverlap === next.keyboardOverlap &&
    current.threadId === next.threadId
  )
    return;
  obstacles.set(id, next);
  changed();
}

/** `id` is one mounted inline player; `key` the video it shows on screen, or null while it doesn't. */
export function setInlineVideo(id: string, key: string | null) {
  if ((inline.get(id) ?? null) === key) return;
  if (key === null) inline.delete(id);
  else inline.set(id, key);
  changed();
}

export function setFloatingPillDocked(next: boolean) {
  if (docked === next) return;
  docked = next;
  changed();
}

export function floatingPlayerSurroundings() {
  return snapshot;
}

export function subscribeFloatingPlayerSurroundings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
