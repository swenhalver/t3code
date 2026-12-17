import { NavigationContext } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import {
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Animated,
  AppState,
  Modal,
  Pressable,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import * as Device from "expo-device";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import {
  type EdgeInsets,
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { MediaPreviewHeader } from "../../components/MediaPreviewHeader";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { isDarkThemeColor } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import type { MediaActionsSource } from "../../lib/mediaActionsSource";
import {
  fullscreenVideoClosed,
  fullscreenVideoOpened,
  useFullscreenVideoOpen,
  useMediaAudioSessionHold,
} from "../../lib/videoAudioSession";
import {
  canRotateFullscreenVideo,
  videoFullscreenOrientation,
} from "../../lib/videoFullscreenOrientation";
import { useMediaActions } from "../../state/mediaActions";
import { mediaPlaybackUrl } from "../../lib/mediaProxy";
import { readShuttleDark, saveShuttleDark, useShuttleDark } from "./shuttleDark";
import { shuttlePlaybackChanged, shuttlePositionSession } from "./shuttlePositionSession";
import {
  parseShuttleMessage,
  SHUTTLE_DEFAULT_DECK,
  SHUTTLE_PLAYER_ORIGIN,
  shuttleDarkScope,
  shuttleIntrinsicSize,
  shuttlePlayerPage,
  type ShuttleFilmState,
  type ShuttlePlayerKind,
  type ShuttleTheme,
} from "./shuttlePlayerHost";
import { ShuttleThreadScopeContext, ThreadMediaMessageContext } from "./shuttleThreadScope";
import {
  adoptNowPlaying,
  handOffNowPlaying,
  peekNowPlaying,
  peekNowPlayingItem,
} from "./nowPlaying";
import {
  shuttleCarrierAdopt,
  shuttleCarrierCarry,
  shuttleCarrierStandby,
  shuttleCarrierState,
  shuttleCarrierStop,
  shuttleCarrierSupported,
  subscribeShuttleCarrier,
  takeForgottenShuttlePosition,
  type ShuttleCarrierEvent,
} from "./shuttleCarrier";

// The app's theme tokens under the names the player's CSS reads (T3's web theme variables).
const THEME_TOKENS = [
  ["--card", "--color-card"],
  ["--background", "--color-screen"],
  ["--foreground", "--color-foreground"],
  ["--muted-foreground", "--color-foreground-muted"],
  ["--border", "--color-border"],
  ["--popover", "--color-card"],
  ["--popover-foreground", "--color-foreground"],
  ["--primary", "--color-primary"],
  ["--primary-foreground", "--color-primary-foreground"],
  ["--app-theme-accent", "--color-primary"],
  ["--app-theme-accent-foreground", "--color-primary-foreground"],
  ["--ring", "--color-focus"],
] as const;

function useShuttleTheme(): ShuttleTheme {
  const colors = useUniwindTheme();
  const vars: Record<string, string> = {};
  for (const [name, source] of THEME_TOKENS) {
    const value = colors[source];
    if (typeof value === "string" && value) vars[name] = value;
  }
  const card = vars["--card"];
  return { scheme: card !== undefined && isDarkThemeColor(card) ? "dark" : "light", vars };
}

export interface ShuttlePlayerProps {
  /** An http(s) or local file URL the player can stream (see isShuttlePlayableUri). */
  readonly uri: string;
  readonly kind: ShuttlePlayerKind;
  readonly title: string;
  readonly environmentId?: string | null;
  readonly autoPlay?: boolean;
  /**
   * "intrinsic": as wide as the parent allows, as tall as the picture plus the deck (chat, cards).
   * "fill": fills the parent; the picture keeps its shape inside with the deck under it (full-screen views).
   */
  readonly layout: "intrinsic" | "fill";
  /** Intrinsic video: the tallest the picture may be (a portrait video narrows instead). */
  readonly maxPictureHeight?: number;
  readonly style?: StyleProp<ViewStyle>;
  /** Pauses while true (sharing, the row scrolled away, …). */
  readonly paused?: boolean;
  /** The full-screen player itself: not paused when a full-screen video opens; its button leaves full screen. */
  readonly fullscreen?: boolean;
  /** Full screen: where the inline player was. */
  readonly start?: ShuttleFilmState | null;
  /** Save and share in the full-screen title bar. */
  readonly actionsSource?: MediaActionsSource;
  /** Identifies the file across re-signed URLs, so its cached bytes are reused (defaults to the URL sans query). */
  readonly cacheKey?: string;
  /** A fresh URL for Retry (a signed URL may have expired). */
  readonly resolveUri?: () => Promise<string | null>;
  readonly onPlaybackStart?: () => void;
  readonly onPlayingChange?: (playing: boolean) => void;
  /** Full screen: its Exit button or a swipe down, with where the film is. */
  readonly onExitFullscreen?: (state: ShuttleFilmState) => void;
  /** Where the film is (and its length once known), at most once a second. */
  readonly onState?: (state: ShuttleFilmState & { readonly d: number | null }) => void;
  /** The page's play, pause and forget-position calls, while the player is mounted. */
  readonly connect?: (send: ((method: "play" | "pause" | "forget") => void) | null) => void;
  /** Full screen: the deck showed or hid. */
  readonly onControlsChange?: (visible: boolean) => void;
}

/**
 * The T3 Shuttle Player (design F, the desktop's video player) in a WebView: the same player code and CSS as the
 * desktop, built for the phone by the player's own repository and vendored by scripts/sync-shuttle-player.mts. The
 * WebView streams the file from T3's server (direct or through T3 Connect) with range requests, so large videos
 * seek without being copied into the app. The app owns the iOS audio session and pauses the player when it must.
 */
export function ShuttlePlayer(props: ShuttlePlayerProps) {
  const [attempt, setAttempt] = useState(0);
  const [uri, setUri] = useState(props.uri);
  // A newer URL for the same file replaces the one a retry minted.
  const [propUri, setPropUri] = useState(props.uri);
  if (propUri !== props.uri) {
    setPropUri(props.uri);
    setUri(props.uri);
  }
  const [failed, setFailed] = useState(false);
  const gt = useGT();
  const retry = async () => {
    const next = props.resolveUri ? await props.resolveUri().catch(() => null) : uri;
    if (next !== null) setUri(next);
    setFailed(false);
    setAttempt((value) => value + 1);
  };
  return (
    <View style={[props.layout === "fill" ? { flex: 1 } : { width: "100%" }, props.style]}>
      <ShuttleWebPlayer
        key={attempt}
        {...props}
        uri={uri}
        autoPlay={props.autoPlay === true || attempt > 0}
        onFailure={() => setFailed(true)}
      />
      {failed ? (
        <View className="absolute inset-0 items-center justify-center gap-1 rounded-[10px] bg-card px-4">
          <AppText className="text-center text-sm text-foreground-muted">
            {props.kind === "audio" ? <T>Audio unavailable</T> : <T>Video unavailable</T>}
          </AppText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.kind === "audio" ? gt`Retry audio` : gt`Retry video`}
            onPress={() => void retry()}
            className="min-h-11 justify-center px-4"
          >
            <AppText className="text-sm font-t3-medium text-foreground">
              <T>Retry</T>
            </AppText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

type PageMethod =
  | "pause"
  | "play"
  | "forget"
  | "setSource"
  | "setTheme"
  | "setDark"
  | "resume"
  | "appState"
  | "carrierWarm"
  | "carrierFailed"
  | "carrierReturn";

function callPage(webview: RefObject<WebView<object> | null>, method: PageMethod, arg?: unknown) {
  const call = `window.__t3ShuttleMobile && window.__t3ShuttleMobile.${method}(${arg === undefined ? "" : JSON.stringify(arg)});`;
  webview.current?.injectJavaScript(`try { ${call} } catch (e) {} true;`);
}

/** Signed URLs differ per mint; the file is the URL without its query and fragment. */
function shuttleCacheKey(uri: string) {
  return uri.replace(/[?#].*$/, "");
}

/** The cache's URL for `uri`, keeping a fragment such as #t= (the cache fetches without it). */
function shuttlePlaybackUrl(key: string, uri: string) {
  const hash = uri.indexOf("#");
  const base = hash < 0 ? uri : uri.slice(0, hash);
  const proxied = mediaPlaybackUrl(key, base);
  return proxied === base ? uri : proxied + (hash < 0 ? "" : uri.slice(hash));
}

// Dev builds on a Simulator play silently: its sound comes out of the developer's Mac. The page's own mute button
// cannot undo it. Never in a build for a real device.
const SIMULATOR_SILENCE =
  __DEV__ && !Device.isDevice
    ? `(function(){var hush=function(e){var v=e.target;if(v instanceof HTMLMediaElement&&!v.muted)v.muted=true;};["loadstart","play","playing","volumechange"].forEach(function(t){document.addEventListener(t,hush,true);});})();true;`
    : undefined;

/** Whether the screen holding the player is the one on show; always true outside a navigator (the app's root). */
function useScreenFocused() {
  const navigation = useContext(NavigationContext);
  return useSyncExternalStore(
    (listener) => {
      if (!navigation) return () => {};
      const offFocus = navigation.addListener("focus", listener);
      const offBlur = navigation.addListener("blur", listener);
      return () => {
        offFocus();
        offBlur();
      };
    },
    () => navigation?.isFocused() ?? true,
  );
}

function releaseToken(token: RefObject<ReturnType<typeof acquireAudioSession> | null>) {
  const current = token.current;
  token.current = null;
  if (current) void releaseAudioSession(current).catch(() => {});
}

function ShuttleWebPlayer(props: ShuttlePlayerProps & { readonly onFailure: () => void }) {
  const scope = useContext(ShuttleThreadScopeContext);
  const theme = useShuttleTheme();
  const webview = useRef<WebView<object>>(null);
  const growable = props.layout === "intrinsic";
  const darkScope = shuttleDarkScope(scope);
  const cacheKey = props.cacheKey ?? shuttleCacheKey(props.uri);
  const playbackUrl = (uri: string) => shuttlePlaybackUrl(cacheKey, uri);
  // Built once per player: a new page would reload the WebView. Later changes go through injectJavaScript.
  const threadId = scope?.threadId ?? null;
  const [page] = useState(() => {
    const dark = readShuttleDark(darkScope.key);
    // Its sound played on after the thread was left: the picture carries on from there.
    const adopted = props.fullscreen === true ? null : peekNowPlaying(cacheKey, threadId);
    // The app's native carrier plays it: the page takes the sound back from it once loaded (no autoplay).
    const carried =
      adopted !== null && peekNowPlayingItem(cacheKey, threadId)?.carrierId !== undefined;
    const start = adopted ?? props.start;
    const src = playbackUrl(props.uri);
    return shuttlePlayerPage({
      src,
      ...(src === props.uri ? {} : { identitySrc: props.uri }),
      kind: props.kind,
      title: props.title,
      environmentId: props.environmentId ?? scope?.environmentId ?? null,
      darkScope,
      ...(dark === null ? {} : { dark }),
      autoplay: adopted ? adopted.playing && !carried : props.autoPlay === true,
      ...(takeForgottenShuttlePosition(cacheKey) ? { forget: true } : {}),
      growable,
      theme,
      positionSession: shuttlePositionSession(),
      ...(props.fullscreen === true
        ? { fullscreen: true, rotatable: canRotateFullscreenVideo }
        : {}),
      ...(start ? { start: { t: start.t, rate: start.rate } } : {}),
      ...(shuttleCarrierSupported && props.kind === "video" ? { nativeCarrier: true } : {}),
    });
  });
  const mobileCall = (method: PageMethod, arg?: unknown) => callPage(webview, method, arg);

  // A newly minted URL for the same file, and theme changes, go to the running page (applied when paused).
  const sentUri = useRef(props.uri);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a renewed file URL to the media cache, or to the running WebView page when it streams directly
  useEffect(() => {
    if (sentUri.current === props.uri) return;
    sentUri.current = props.uri;
    // Through the cache the page's URL stays the same; only the cache's upstream changes.
    if (playbackUrl(props.uri) === props.uri) callPage(webview, "setSource", props.uri);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the cache key is fixed for this player
  }, [props.uri]);
  const themeKey = JSON.stringify(theme);
  const sentTheme = useRef(themeKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restyles the running WebView page when the app theme changes
  useEffect(() => {
    if (sentTheme.current === themeKey) return;
    sentTheme.current = themeKey;
    callPage(webview, "setTheme", JSON.parse(themeKey));
  }, [themeKey]);

  // Another player in this project (or thread) changed Dark mode: this one follows.
  const savedDark = useShuttleDark(darkScope.key);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands another player's Dark mode change to the running WebView page
  useEffect(() => {
    if (savedDark !== null) callPage(webview, "setDark", savedDark);
  }, [savedDark]);

  // Inline: Full screen opens the full-screen player where the film is; leaving it carries on here from there.
  const [fullscreenFrom, setFullscreenFrom] = useState<ShuttleFilmState | null>(null);
  const exitFullscreen = (state: ShuttleFilmState) => {
    setFullscreenFrom(null);
    callPage(webview, "resume", state);
  };

  const [metrics, setMetrics] = useState<{ aspect: number | null; deck: number; extra: number }>({
    aspect: null,
    deck: SHUTTLE_DEFAULT_DECK[props.kind],
    extra: 0,
  });
  const [width, setWidth] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  useMediaAudioSessionHold(playing);

  // The iOS audio session is owned while playing, like the app's other players; losing it pauses the page.
  const token = useRef<ReturnType<typeof acquireAudioSession> | null>(null);
  const release = () => releaseToken(token);
  const reportedPlaying = useRef(false);
  // The app's native carrier has (or is taking) the film's sound off screen; it owns the playing state meanwhile.
  const carrierId = useId();
  // Where the film was last seen playing (the page's report, or the carrier's off screen).
  const lastState = useRef<{ state: ShuttleFilmState; at: number } | null>(null);
  // engaged: the carrier has (or is taking) the sound for this page; handing: given to the now-playing bar.
  const carrier = useRef({ engaged: false, away: false, handing: false });
  const idle = { engaged: false, away: false, handing: false };
  // The page's last duration and skip length, for a carrier started without a standby.
  const filmExtras = useRef({ duration: 0, skip: 10 });
  const pageReady = useRef(false);
  const returnOnReady = useRef(false);
  const reportPlaying = (now: boolean) => {
    if (reportedPlaying.current !== now) {
      reportedPlaying.current = now;
      shuttlePlaybackChanged(now);
    }
    setPlaying(now);
    props.onPlayingChange?.(now);
  };
  const onPlayback = useEffectEvent((now: boolean) => {
    // Off screen the carrier plays on the session this player holds (its own events report playing): never released
    // under it.
    if (carrier.current.engaged && AppState.currentState === "background") return;
    if (reportedPlaying.current !== now) {
      reportedPlaying.current = now;
      shuttlePlaybackChanged(now);
    }
    setPlaying(now);
    props.onPlayingChange?.(now);
    if (!now) {
      release();
      return;
    }
    if (token.current && isAudioSessionOwner(token.current)) return;
    props.onPlaybackStart?.();
    const next = acquireAudioSession("playback", () => {
      token.current = null;
      // Given to the now-playing bar: the page pauses once the carrier is heard.
      if (!carrier.current.handing) mobileCall("pause");
    });
    if (!isAudioSessionOwner(next)) {
      mobileCall("pause");
      return;
    }
    token.current = next;
    // A background .playback session (the app declares the audio background mode). Mixable: WebKit plays under its
    // own non-mixable session in another process, and a non-mixable app session interrupts it, which on a device
    // paused the film about once a second.
    void activateAudioSession(next, { backgroundPlayback: true, mixWithOthers: true }).catch(
      () => {},
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the shared audio session and the playing count when the player goes away
  useEffect(
    () => () => {
      releaseToken(token);
      if (reportedPlaying.current) shuttlePlaybackChanged(false);
    },
    [],
  );

  // iOS pauses a WebView <video> with sound when the app leaves the screen. The app's own AVPlayer carries the sound
  // meanwhile without a gap either way (shuttleCarrier); the page's <audio> carrier is the fallback.
  const takeBack = useEffectEvent(async () => {
    if (!pageReady.current) {
      returnOnReady.current = true;
      return;
    }
    const state = await shuttleCarrierState(carrierId);
    if (state === null) {
      carrier.current = idle;
      return;
    }
    mobileCall("carrierReturn", state);
  });
  // Back in the thread from the now-playing bar: this player adopts the carrier, holds the session from now, and its
  // page takes the sound back from it once loaded.
  const adopt = useEffectEvent(async (fromId: string) => {
    const state = await shuttleCarrierAdopt(fromId, carrierId);
    if (state === null) return;
    carrier.current = { engaged: true, away: true, handing: false };
    if (state.playing) onPlayback(true);
    void takeBack();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the app's foreground/background state to the running WebView page
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      callPage(webview, "appState", state);
      if (state === "active" && carrier.current.engaged) void takeBack();
    });
    return () => subscription.remove();
  }, []);
  const awayCheck = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCarrier = useEffectEvent((event: ShuttleCarrierEvent) => {
    if (event.id !== carrierId) return;
    switch (event.type) {
      case "audible":
        if (carrier.current.handing) callPage(webview, "pause");
        return;
      case "warm":
        if (carrier.current.handing) return;
        carrier.current = { engaged: true, away: false, handing: false };
        mobileCall("carrierWarm");
        return;
      case "live":
        if (carrier.current.handing) return;
        carrier.current.engaged = true;
        // WebKit pauses the film as the app leaves; should it play on (and the page never say so), two sounds would.
        if (awayCheck.current) clearTimeout(awayCheck.current);
        awayCheck.current = setTimeout(() => {
          if (carrier.current.away || AppState.currentState === "active") return;
          shuttleCarrierStop(carrierId, false);
          carrier.current = idle;
        }, 2500);
        return;
      case "failed":
        if (carrier.current.handing) return;
        carrier.current = idle;
        mobileCall("carrierFailed");
        return;
      case "replaced":
        return;
      case "state":
        if (carrier.current.handing || !carrier.current.engaged) return;
        lastState.current = {
          state: { t: event.t, rate: event.rate, playing: event.playing },
          at: Date.now(),
        };
        reportPlaying(event.playing);
        return;
      case "returning":
        return;
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the app's native carrier while the player is mounted
  useEffect(() => {
    if (!shuttleCarrierSupported) return;
    const unsubscribe = subscribeShuttleCarrier(onCarrier);
    return () => {
      unsubscribe();
      if (awayCheck.current) clearTimeout(awayCheck.current);
    };
  }, []);
  const standBy = (state: Extract<ReturnType<typeof parseShuttleMessage>, { type: "state" }>) => {
    if (!shuttleCarrierSupported || props.kind !== "video") return;
    // The film's own pause as the app leaves is not a reason to stand down; the carrier has it by then.
    if (AppState.currentState === "background") return;
    if (!state.carry || !state.playing) {
      shuttleCarrierStandby(carrierId, null);
      return;
    }
    shuttleCarrierStandby(carrierId, {
      url: playbackUrl(props.uri).replace(/#.*$/, ""),
      title: props.title,
      t: state.t,
      rate: state.rate,
      at: state.at,
      duration: state.d ?? 0,
      skip: state.skip,
    });
  };

  // The page keeps its position when the screen or the caller pauses it. Leaving the app does not pause it.
  const focused = useScreenFocused();
  const fullscreenOpen = useFullscreenVideoOpen();
  const mustPause =
    props.paused === true || !focused || (fullscreenOpen && props.fullscreen !== true);

  // Leaving the thread while it plays hands the sound to the app's now-playing player; coming back takes it back.
  const messageId = useContext(ThreadMediaMessageContext);
  // With the native carrier the page plays on until the carrier, already in step, is heard: no gap.
  const handOff = useEffectEvent((): boolean => {
    if (props.fullscreen === true || scope === null || threadId === null) return false;
    if (!reportedPlaying.current) return false;
    const seen = lastState.current;
    const rate = seen?.state.rate ?? 1;
    const at = Date.now();
    const t = seen ? seen.state.t + ((at - seen.at) / 1000) * rate : 0;
    const native = shuttleCarrierSupported && !carrier.current.engaged;
    if (native) {
      carrier.current = { engaged: false, away: false, handing: true };
      const film = {
        url: playbackUrl(props.uri).replace(/#.*$/, ""),
        title: props.title,
        t,
        rate,
        at,
        ...filmExtras.current,
      };
      void shuttleCarrierCarry(carrierId, film).then((audible) => {
        if (audible) callPage(webview, "pause");
      });
      // Never two sounds for long, whatever the carrier does.
      setTimeout(() => {
        if (carrier.current.handing) callPage(webview, "pause");
      }, 1500);
    }
    handOffNowPlaying({
      key: cacheKey,
      uri: props.uri,
      kind: props.kind,
      title: props.title,
      environmentId: scope.environmentId,
      threadId,
      threadTitle: scope.threadTitle ?? null,
      projectTitle: scope.projectTitle ?? null,
      messageId,
      resolveUri: props.resolveUri,
      start: { t, rate, playing: true },
      ...(native ? { carrierId } : {}),
    });
    return native;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses the WebView player when the screen, caller or a full-screen video takes over, handing its sound on when the screen was left
  useEffect(() => {
    if (!focused && handOff()) return;
    if (mustPause) callPage(webview, "pause");
  }, [mustPause, focused]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the media back from the now-playing player when its thread is on screen again
  useEffect(() => {
    if (!focused || props.fullscreen === true) return;
    if (takeForgottenShuttlePosition(cacheKey)) callPage(webview, "forget");
    const state = adoptNowPlaying(cacheKey, threadId);
    if (state === null) return;
    if (state.carrierId === undefined) callPage(webview, "resume", state);
    else void adopt(state.carrierId);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the cache key and thread are fixed for this player
  }, [focused]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a thread replaced on screen (iPad's split view) unmounts its players without a blur; a carrier not handed on stops with it
  useEffect(
    () => () => {
      handOff();
      if (carrier.current.handing) return;
      shuttleCarrierStandby(carrierId, null);
      shuttleCarrierStop(carrierId, false);
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the carrier id is fixed for this player
    [],
  );
  const { connect } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes this page's play, pause and forget calls to its owner
  useEffect(() => {
    if (!connect) return;
    connect((method) => callPage(webview, method));
    return () => connect(null);
  }, [connect]);

  const onMessage = (event: WebViewMessageEvent) => {
    const message = parseShuttleMessage(event.nativeEvent.data);
    if (message === null) return;
    switch (message.type) {
      case "layout":
        setMetrics({ aspect: message.aspect, deck: message.deck, extra: message.extra });
        return;
      case "playback":
        onPlayback(message.playing);
        return;
      case "ready":
        if (!message.ok) props.onFailure();
        else if (mustPause) mobileCall("pause");
        pageReady.current = message.ok;
        if (message.ok && returnOnReady.current) {
          returnOnReady.current = false;
          void takeBack();
        }
        return;
      case "error":
        onPlayback(false);
        props.onFailure();
        return;
      case "dark":
        saveShuttleDark(darkScope.key, message.on);
        return;
      case "fullscreen": {
        const { type: _type, ...state } = message;
        if (props.fullscreen === true) props.onExitFullscreen?.(state);
        else setFullscreenFrom(state);
        return;
      }
      case "state": {
        const { type: _type, at: _at, carry: _carry, skip: _skip, ...state } = message;
        if (!carrier.current.engaged) {
          lastState.current = {
            state: { t: state.t, rate: state.rate, playing: state.playing },
            at: Date.now(),
          };
        }
        filmExtras.current = { duration: state.d ?? 0, skip: message.skip };
        props.onState?.(state);
        standBy(message);
        return;
      }
      case "away":
        carrier.current.away = true;
        return;
      case "carrierDone":
        shuttleCarrierStop(carrierId, true);
        carrier.current = idle;
        return;
      case "rotate":
        videoFullscreenOrientation("rotate");
        return;
      case "controls":
        props.onControlsChange?.(message.visible);
        return;
    }
  };

  const size =
    props.layout === "intrinsic" && width !== null
      ? shuttleIntrinsicSize({
          kind: props.kind,
          availableWidth: width,
          aspect: metrics.aspect,
          deck: metrics.deck,
          extra: metrics.extra,
          maxPictureHeight: props.maxPictureHeight ?? 480,
        })
      : null;

  const webView = (
    <WebView
      ref={webview}
      source={{ html: page, baseUrl: SHUTTLE_PLAYER_ORIGIN }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) =>
        request.url === SHUTTLE_PLAYER_ORIGIN || request.url === "about:blank"
      }
      onMessage={onMessage}
      injectedJavaScriptBeforeContentLoaded={SIMULATOR_SILENCE}
      onContentProcessDidTerminate={() => props.onFailure()}
      javaScriptEnabled
      domStorageEnabled
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      allowsFullscreenVideo={false}
      allowsPictureInPictureMediaPlayback={false}
      allowsLinkPreview={false}
      setSupportMultipleWindows={false}
      textInteractionEnabled={false}
      webviewDebuggingEnabled={__DEV__}
      style={{ flex: 1, backgroundColor: "transparent" }}
      containerStyle={{ backgroundColor: "transparent" }}
    />
  );

  const fullscreenPlayer =
    fullscreenFrom !== null ? (
      <ShuttleFullscreen
        uri={props.uri}
        title={props.title}
        environmentId={props.environmentId ?? null}
        start={fullscreenFrom}
        actionsSource={props.actionsSource}
        cacheKey={cacheKey}
        resolveUri={props.resolveUri}
        onExit={(state) => exitFullscreen(state ?? fullscreenFrom)}
      />
    ) : null;

  if (props.layout === "fill") {
    return (
      <View style={{ flex: 1 }}>
        {webView}
        {fullscreenPlayer}
      </View>
    );
  }
  // Until the column's width is known the page loads in a box of the usual height, so it does not wait on layout.
  const box = size ?? {
    width: "100%" as const,
    height:
      props.kind === "audio" ? metrics.deck : Math.round((width ?? 0) / (16 / 9)) + metrics.deck,
  };
  return (
    <View
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
      style={{ width: "100%" }}
    >
      <View style={box}>{webView}</View>
      {fullscreenPlayer}
    </View>
  );
}

function ModalInsets(props: { readonly children: (insets: EdgeInsets) => ReactNode }) {
  return props.children(useSafeAreaInsets());
}

/**
 * The full-screen Shuttle player: the app's own screen (not AVKit's), opened from a player's Full screen button or a
 * video tile. Portrait shows the title bar above the picture; landscape gives the picture the whole screen with the
 * title bar floating over it, fading with the player's deck. On iPhone the screen may turn while it is open (Rotate
 * turns it even under the rotation lock) and returns to portrait when it closes.
 */
export function ShuttleFullscreen(props: {
  /** Null while the file's URL is being minted. */
  readonly uri: string | null;
  readonly failed?: boolean;
  readonly title: string;
  readonly environmentId: string | null;
  readonly start?: ShuttleFilmState | null;
  readonly actionsSource?: MediaActionsSource;
  readonly cacheKey?: string;
  readonly resolveUri?: () => Promise<string | null>;
  /** With where the film is (null if it never reported). */
  readonly onExit: (state: ShuttleFilmState | null) => void;
}) {
  const gt = useGT();
  const screen = useWindowDimensions();
  const landscape = screen.width > screen.height;
  const latest = useRef<ShuttleFilmState | null>(props.start ?? null);
  const close = () => props.onExit(latest.current);
  const media = useMediaActions(props.actionsSource, close);
  const [chrome] = useState(() => new Animated.Value(1));
  const [chromeShown, setChromeShown] = useState(true);
  const showChrome = (visible: boolean) => {
    setChromeShown(visible);
    Animated.timing(chrome, {
      toValue: visible ? 1 : 0,
      duration: 200,
      useNativeDriver: true,
    }).start();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks full-screen video open for inline players and lets the iPhone turn while it is
  useEffect(() => {
    fullscreenVideoOpened();
    videoFullscreenOrientation("open");
    return () => {
      fullscreenVideoClosed();
      videoFullscreenOrientation("close");
    };
  }, []);

  const header = (insets: EdgeInsets) => (
    <Animated.View
      pointerEvents={chromeShown ? "auto" : "none"}
      style={[
        { opacity: chrome },
        landscape
          ? {
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              zIndex: 2,
              paddingTop: Math.max(insets.top, 8),
              paddingLeft: insets.left,
              paddingRight: insets.right,
              paddingBottom: 16,
            }
          : null,
      ]}
    >
      {landscape ? (
        // A plain View: Animated.View drops experimental_backgroundImage. Fades out like the deck's own shade.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            experimental_backgroundImage:
              "linear-gradient(to bottom, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.5) 65%, rgba(0,0,0,0) 100%)",
          }}
        />
      ) : null}
      <MediaPreviewHeader
        title={props.title}
        media={media}
        closeAccessibilityLabel={gt`Close video`}
        onClose={close}
      />
    </Animated.View>
  );

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      supportedOrientations={["portrait", "landscape-left", "landscape-right"]}
      onRequestClose={close}
      statusBarTranslucent
    >
      {/* A Modal is its own window: its insets follow its rotation only with a provider inside it. */}
      <SafeAreaProvider>
        <ModalInsets>
          {(insets) => (
            <View
              className="flex-1 bg-black"
              style={
                landscape
                  ? null
                  : { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 8) }
              }
            >
              {header(insets)}
              <View className={landscape ? "flex-1" : "flex-1 px-2"}>
                {props.uri !== null ? (
                  <ShuttlePlayer
                    uri={props.uri}
                    kind="video"
                    title={props.title}
                    environmentId={props.environmentId}
                    layout="fill"
                    fullscreen
                    start={props.start}
                    autoPlay={props.start ? props.start.playing : true}
                    cacheKey={props.cacheKey}
                    paused={media.sharing}
                    resolveUri={props.resolveUri}
                    onExitFullscreen={(state) => {
                      latest.current = state;
                      close();
                    }}
                    onState={(state) => {
                      latest.current = state;
                    }}
                    onControlsChange={showChrome}
                  />
                ) : (
                  <View className="flex-1 items-center justify-center gap-3 px-6">
                    {props.failed ? (
                      <AppText className="text-center text-sm text-white/80">
                        <T>Could not load this video. Check the connection and try again.</T>
                      </AppText>
                    ) : (
                      <AppActivityIndicator
                        color="#ffffff"
                        accessibilityLabel={gt`Loading video`}
                      />
                    )}
                  </View>
                )}
              </View>
            </View>
          )}
        </ModalInsets>
      </SafeAreaProvider>
    </Modal>
  );
}
