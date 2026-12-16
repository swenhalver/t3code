import { AppState } from "react-native";

/**
 * Saved positions on the phone last for the app's session: until iOS ends the app, or until it has sat in the
 * background for 30 minutes with nothing playing (background playback is not idle). The player pages tag positions
 * with this id and ignore other sessions' (see the player's savedPosition).
 */
const IDLE_MS = 30 * 60 * 1000;
const newSession = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let session = newSession();
let playing = 0;
let idleSince: number | null = null;
let background = AppState.currentState === "background";

AppState.addEventListener("change", (state) => {
  if (state === "background") {
    background = true;
    idleSince = playing > 0 ? null : Date.now();
    return;
  }
  if (state !== "active") return;
  if (background && idleSince !== null && Date.now() - idleSince >= IDLE_MS) session = newSession();
  background = false;
  idleSince = null;
});

export function shuttlePositionSession(): string {
  return session;
}

/** A player started (true) or stopped (false) playing. */
export function shuttlePlaybackChanged(nowPlaying: boolean) {
  playing = Math.max(0, playing + (nowPlaying ? 1 : -1));
  if (!background) return;
  idleSince = playing > 0 ? null : (idleSince ?? Date.now());
}
