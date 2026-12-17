import { SHUTTLE_PLAYER_HOST_MARKER, SHUTTLE_PLAYER_PAGE } from "./shuttlePlayerPage.generated";

/**
 * The page's origin. Its localStorage (skip length, dark mode per project, saved positions) is kept under it by the
 * WebView, shared by every player in the app, as the desktop player keeps it in T3's window. Plain http so files
 * served by a paired Mac over http are not mixed content.
 */
export const SHUTTLE_PLAYER_ORIGIN = "http://t3-shuttle-player.invalid/";

export type ShuttlePlayerKind = "video" | "audio";

/** Where dark mode is saved: one setting per T3 project, or per thread for scratch threads (as on the desktop). */
export interface ShuttleDarkScope {
  readonly key: string;
  readonly scope: "project" | "thread" | "other";
}

export interface ShuttleThreadScope {
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly projectIsScratch: boolean;
  /** Names for the now-playing bar when this thread's media plays on elsewhere. */
  readonly threadTitle?: string;
  readonly projectTitle?: string | null;
}

export const SHUTTLE_DARK_PREFIX = "t3-shuttle-dark:";

export function shuttleDarkScope(scope: ShuttleThreadScope | null): ShuttleDarkScope {
  if (scope === null) return { key: `${SHUTTLE_DARK_PREFIX}other`, scope: "other" };
  if (scope.projectId !== null && !scope.projectIsScratch) {
    return {
      key: `${SHUTTLE_DARK_PREFIX}project:${scope.environmentId}:${scope.projectId}`,
      scope: "project",
    };
  }
  if (scope.threadId !== null) {
    return {
      key: `${SHUTTLE_DARK_PREFIX}thread:${scope.environmentId}:${scope.threadId}`,
      scope: "thread",
    };
  }
  return { key: `${SHUTTLE_DARK_PREFIX}other`, scope: "other" };
}

export interface ShuttleTheme {
  readonly scheme: "light" | "dark";
  /** T3's theme variable names (the player's CSS reads --card, --foreground, --app-theme-accent, …). */
  readonly vars: Readonly<Record<string, string>>;
}

/** Where a film is, handed between the inline and the full-screen player. */
export interface ShuttleFilmState {
  readonly t: number;
  readonly rate: number;
  readonly playing: boolean;
}

export interface ShuttleHostConfig {
  readonly src: string;
  readonly kind: ShuttlePlayerKind;
  readonly title: string;
  readonly environmentId: string | null;
  readonly darkScope: ShuttleDarkScope;
  /** The app's saved Dark mode for darkScope; absent until a player has reported it. */
  readonly dark?: boolean;
  readonly autoplay: boolean;
  readonly growable: boolean;
  readonly theme: ShuttleTheme;
  readonly fullscreen?: boolean;
  readonly rotatable?: boolean;
  readonly start?: { readonly t: number; readonly rate: number };
  /** Saved positions count only within this app session (see shuttlePositionSession). */
  readonly positionSession?: string;
  /** The real file when src is the app's local media cache, so saved positions follow the file. */
  readonly identitySrc?: string;
  /** iOS: the app carries the film's sound in its own player while off screen (see shuttleCarrier). */
  readonly nativeCarrier?: boolean;
  /** The now-playing bar's close forgot this file's position: the page starts from the beginning. */
  readonly forget?: boolean;
}

/** The page for one player: the vendored page with its settings in place of the host marker. */
export function shuttlePlayerPage(config: ShuttleHostConfig): string {
  // A string inside an inline <script>: no "</script" or "<!--" may appear, so "<" is escaped.
  const json = JSON.stringify(config).replace(/</g, "\\u003c");
  return SHUTTLE_PLAYER_PAGE.replace(SHUTTLE_PLAYER_HOST_MARKER, () => json);
}

export type ShuttleMessage =
  | { readonly type: "ready"; readonly ok: boolean; readonly status: string }
  | {
      readonly type: "layout";
      readonly aspect: number | null;
      readonly deck: number;
      readonly extra: number;
    }
  | { readonly type: "playback"; readonly playing: boolean }
  | { readonly type: "error"; readonly code: number }
  | { readonly type: "dark"; readonly on: boolean }
  | ({ readonly type: "fullscreen" } & ShuttleFilmState)
  | ({
      readonly type: "state";
      readonly d: number | null;
      /** When t was read (the page's Date.now()). */
      readonly at: number;
      /** A video with sound playing on screen: the app's native carrier stands by for it. */
      readonly carry: boolean;
      readonly skip: number;
    } & ShuttleFilmState)
  | { readonly type: "away" }
  | { readonly type: "carrierDone" }
  | { readonly type: "rotate" }
  | { readonly type: "controls"; readonly visible: boolean };

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Messages from the page; anything malformed is ignored. */
export function parseShuttleMessage(data: string): ShuttleMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "ready":
      return { type: "ready", ok: message.ok === true, status: String(message.status ?? "") };
    case "layout":
      if (!finite(message.deck) || !finite(message.extra)) return null;
      return {
        type: "layout",
        aspect: finite(message.aspect) && message.aspect > 0 ? message.aspect : null,
        deck: Math.max(0, message.deck),
        extra: Math.max(0, message.extra),
      };
    case "playback":
      return { type: "playback", playing: message.playing === true };
    case "error":
      return { type: "error", code: finite(message.code) ? message.code : 0 };
    case "dark":
      return { type: "dark", on: message.on === true };
    case "fullscreen":
    case "state": {
      const state = {
        t: finite(message.t) && message.t > 0 ? message.t : 0,
        rate: finite(message.rate) && message.rate > 0 ? message.rate : 1,
        playing: message.playing === true,
      };
      if (message.type === "fullscreen") return { type: "fullscreen", ...state };
      return {
        type: "state",
        ...state,
        d: finite(message.d) && message.d > 0 ? message.d : null,
        at: finite(message.at) ? message.at : Date.now(),
        carry: message.carry === true,
        skip: finite(message.skip) && message.skip > 0 ? message.skip : 10,
      };
    }
    case "rotate":
      return { type: "rotate" };
    case "away":
      return { type: "away" };
    case "carrierDone":
      return { type: "carrierDone" };
    case "controls":
      return { type: "controls", visible: message.visible !== false };
    default:
      return null;
  }
}

/** Deck heights before the page reports its own (a phone-width player at the default text size). */
export const SHUTTLE_DEFAULT_DECK = { video: 82, audio: 86 } as const;

/**
 * The WebView's size for a player laid out in a column: the picture at the video's shape (16:9 until known) with the
 * deck under it, as wide as the column allows; a tall picture is held to `maxPictureHeight` and narrows instead. Audio
 * is the deck alone. `extra` is room a popup asked for below the player.
 */
export function shuttleIntrinsicSize(input: {
  readonly kind: ShuttlePlayerKind;
  readonly availableWidth: number;
  readonly aspect: number | null;
  readonly deck: number;
  readonly extra: number;
  readonly maxPictureHeight: number;
}): { readonly width: number; readonly height: number } {
  const width = Math.max(0, input.availableWidth);
  if (input.kind === "audio") return { width, height: Math.ceil(input.deck + input.extra) };
  const aspect = input.aspect ?? 16 / 9;
  const picture = Math.min(width / aspect, Math.max(0, input.maxPictureHeight));
  return {
    width: Math.floor(Math.min(width, picture * aspect)),
    height: Math.ceil(picture + input.deck + input.extra),
  };
}
