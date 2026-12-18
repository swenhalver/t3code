import { createShuttlePositionStore, type ShuttlePosition } from "./shuttlePositionStore";
import { shuttlePositionSession } from "./shuttlePositionSession";

/** This app session's saved positions (see shuttlePositionStore and shuttlePositionSession). */
const store = createShuttlePositionStore(shuttlePositionSession);

/** Where `identity` was left this session, or null to start from the beginning. */
export function savedShuttlePosition(identity: string | null, duration?: number): number | null {
  return store.saved(identity, duration);
}

/** The same with the file's length; the same object until it is kept again. */
export function shuttleLeftAt(identity: string | null): ShuttlePosition | null {
  return store.left(identity);
}

export function keepShuttlePosition(identity: string | null, t: number, d: number) {
  store.keep(identity, t, d);
}

/** The player was closed at `t`; playing the file again resumes there. */
export function closeShuttlePosition(identity: string | null, t: number, d: number) {
  store.close(identity, t, d);
}
