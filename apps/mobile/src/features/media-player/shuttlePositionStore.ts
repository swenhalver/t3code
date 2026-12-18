/**
 * Where each file was left, as the desktop Shuttle player keeps it: a file opened again starts there, paused. Near the
 * start or finished clears it (the next play starts over), and closing the player keeps it, as on the Mac. Entries are
 * tagged with the app session they were saved in (`session`), and other sessions' are ignored.
 */
const POSITION_MIN = 3;
const POSITION_CAP = 500;

/** Where a file was left, and its length. */
export interface ShuttlePosition {
  readonly t: number;
  readonly d: number;
}

interface Saved extends ShuttlePosition {
  readonly session: string;
}

/** The last stretch that counts as finished: up to 5 s (a tenth of a short clip), or 3% of a long one (at most 60 s). */
function finishZone(duration: number) {
  return Math.max(Math.min(5, duration * 0.1), Math.min(duration * 0.03, 60));
}

function positionAction(t: number, d: number): "keep" | "clear" | "skip" {
  if (!(d > 0) || !Number.isFinite(t)) return "skip";
  return t < POSITION_MIN || t >= d - finishZone(d) ? "clear" : "keep";
}

export function createShuttlePositionStore(session: () => string) {
  const saved = new Map<string, Saved>();
  const keep = (identity: string | null, t: number, d: number) => {
    if (identity === null) return;
    const action = positionAction(t, d);
    if (action === "skip") return;
    saved.delete(identity);
    if (action === "clear") return;
    saved.set(identity, { t, d, session: session() });
    if (saved.size > POSITION_CAP) {
      const oldest = saved.keys().next().value;
      if (oldest !== undefined) saved.delete(oldest);
    }
  };
  /** The same object until `identity` is kept again. */
  const left = (identity: string | null): ShuttlePosition | null => {
    const entry = identity === null ? undefined : saved.get(identity);
    return entry === undefined || entry.session !== session() ? null : entry;
  };
  return {
    left,
    /** Where `identity` was left this session, or null to start from the beginning. */
    saved(identity: string | null, duration?: number): number | null {
      const entry = left(identity);
      if (entry === null) return null;
      if (duration !== undefined && duration > 0 && Math.abs(entry.d - duration) > 1) return null;
      return entry.t;
    },
    keep,
    /** The player was closed at `t`: the next play resumes there. */
    close: keep,
  };
}
