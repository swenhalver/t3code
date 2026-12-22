import { T, useGT } from "gt-react-native";
import {
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Modal,
  type NativeTouchEvent,
  PanResponder,
  Pressable,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  type EdgeInsets,
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { MediaPreviewHeader } from "../../components/MediaPreviewHeader";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import type { MediaActionsSource } from "../../lib/mediaActionsSource";
import { mediaPlaybackUrl, rememberMediaRenewal, renewMediaUrl } from "../../lib/mediaProxy";
import { fullscreenVideoClosed, fullscreenVideoOpened } from "../../lib/videoAudioSession";
import {
  canRotateFullscreenVideo,
  videoFullscreenOrientation,
} from "../../lib/videoFullscreenOrientation";
import { useMediaActions } from "../../state/mediaActions";
import { closeNowPlaying, nameNowPlaying } from "./nowPlaying";
import { playerStart } from "./nowPlayingState";
import { viewerExits } from "./nowPlayingStore";
import {
  FLOATING_DECK_REACH,
  ShuttleCenterRow,
  ShuttleDeck,
  ShuttleSpinner,
  shuttleClock,
  type ShuttlePanel,
} from "./ShuttleDeck";
import { saveShuttleDark, useShuttleDark } from "./shuttleDark";
import {
  command,
  shuttleEngineState,
  shuttleLoad,
  shuttleSetSkip,
  useShuttleAspect,
  useShuttleEngine,
  useShuttleLeftAt,
} from "./shuttleEngine";
import {
  SHUTTLE_DEFAULT_DECK,
  shuttleCenterRowFit,
  shuttleDarkScope,
  shuttleUprightPicture,
  shuttleVideoDeckButtons,
  type ShuttlePlayerKind,
} from "./shuttlePlayerHost";
import { shuttleMediaIdentity } from "./shuttleMediaIdentity";
import { pictureTap, type PictureTap } from "./shuttlePictureTap";
import { savedShuttlePosition } from "./shuttlePositions";
import { saveShuttleSkip, useShuttleSkip } from "./shuttleSettings";
import { ShuttleThreadScopeContext, ThreadMediaMessageContext } from "./shuttleThreadScope";
import { ShuttleVideo } from "./ShuttleVideoView";
import { ShuttleZoom } from "./ShuttleZoom";
import { useIdleControls } from "./useIdleControls";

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
  /** The full-screen player itself: its button leaves full screen. */
  readonly fullscreen?: boolean;
  /**
   * Full screen, when the player draws the title bar and keeps clear of these edges itself. Sideways the picture takes
   * the whole screen and the controls float over it.
   */
  readonly chrome?: {
    readonly sideways: boolean;
    readonly insets: EdgeInsets;
    readonly header: ReactNode;
  };
  /** Save and share in the full-screen title bar. */
  readonly actionsSource?: MediaActionsSource;
  /** Identifies the file across re-signed URLs: the native player's key (defaults to the URL sans query). */
  readonly cacheKey?: string;
  /** A fresh URL once the signed one expired. It may be asked for after this player left the screen. */
  readonly resolveUri?: () => Promise<string | null>;
  readonly onPlaybackStart?: () => void;
  readonly onPlayingChange?: (playing: boolean) => void;
  /** Full screen: its Exit button or a swipe down. */
  readonly onExitFullscreen?: () => void;
  /** Full screen: the controls showed or hid. */
  readonly onControlsChange?: (visible: boolean) => void;
}

/** Signed URLs differ per mint; the file is the URL without its query and fragment. */
export function shuttleCacheKey(uri: string) {
  return uri.replace(/[?#].*$/, "");
}

/** A start time in the URL (#t=12), as the web player honoured it. */
function fragmentStart(uri: string) {
  const match = /#t=(\d+(?:\.\d+)?)/.exec(uri);
  return match?.[1] ? Number(match[1]) : 0;
}

/**
 * The T3 Shuttle Player on the phone: the app's one native player (shuttleEngine, an AVPlayer) with the Shuttle deck
 * drawn natively. Every Shuttle player shows the same playback while it plays its file, so leaving the screen or the
 * app, opening full screen or going back to the thread never reloads it or pauses the sound. Files stream through the
 * app's loopback cache (T3MediaProxy) with range requests, so large videos seek without being copied into the app.
 */
export function ShuttlePlayer(props: ShuttlePlayerProps) {
  const gt = useGT();
  const scope = useContext(ShuttleThreadScopeContext);
  const messageId = useContext(ThreadMediaMessageContext);
  const key = props.cacheKey ?? shuttleCacheKey(props.uri);
  const live = useShuttleEngine(key);
  const skip = useShuttleSkip();
  const darkScope = shuttleDarkScope(scope);
  const dark = useShuttleDark(darkScope.key) === true;
  const video = props.kind === "video";

  // A retry may mint a newer URL for the same file; a newer prop replaces it again.
  const [uri, setUri] = useState(props.uri);
  const [propUri, setPropUri] = useState(props.uri);
  if (propUri !== props.uri) {
    setPropUri(props.uri);
    setUri(props.uri);
  }
  // Through the cache the URL stays the same per file; asking again only updates the cache's upstream.
  const playbackUrl = useMemo(() => mediaPlaybackUrl(uri), [uri]);
  const identity = useMemo(() => shuttleMediaIdentity(props.uri), [props.uri]);
  // Another file has the player: this one still shows where it was left, as if only paused.
  const left = useShuttleLeftAt(key, identity);
  const [stillAt, setStillAt] = useState(
    () => savedShuttlePosition(identity) ?? fragmentStart(props.uri),
  );
  const restsAt = live === null ? (left?.t ?? fragmentStart(props.uri)) : stillAt;
  if (restsAt !== stillAt) setStillAt(restsAt);
  const [meta, setMeta] = useState<{ aspect: number | null; d: number }>({ aspect: null, d: 0 });
  const [retrying, setRetrying] = useState(false);
  const failed = live?.error === true && !retrying;

  const name = () =>
    nameNowPlaying({
      key,
      uri: props.uri,
      kind: props.kind,
      title: props.title,
      environmentId: scope?.environmentId ?? props.environmentId ?? null,
      threadId: scope?.threadId ?? null,
      threadTitle: scope?.threadTitle ?? null,
      projectTitle: scope?.projectTitle ?? null,
      messageId,
      scope,
    });
  const load = (play: boolean, at?: number, from = uri) => {
    if (play) props.onPlaybackStart?.();
    name();
    if (props.resolveUri) {
      rememberMediaRenewal(from, { playerKey: key, resolve: props.resolveUri });
    }
    shuttleLoad(key, {
      url: mediaPlaybackUrl(from),
      title: props.title,
      kind: props.kind,
      t: at ?? savedShuttlePosition(identity, meta.d || undefined) ?? fragmentStart(props.uri),
      play,
      dark: video && dark,
      skip,
      identity,
    });
  };
  const playPause = () => {
    if (live === null) load(true);
    else if (live.playing) command(key, "pause");
    else {
      props.onPlaybackStart?.();
      name();
      command(key, "play");
    }
  };
  const retry = async () => {
    setRetrying(true);
    const at = live?.t;
    const next =
      (props.resolveUri ? await props.resolveUri().catch(() => null) : await renewMediaUrl(uri)) ??
      uri;
    if (next !== uri) setUri(next);
    load(true, at, next);
    setRetrying(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts playback once for an autoplaying player, unless its file already plays
  useEffect(() => {
    if (props.autoPlay !== true) return;
    const start = playerStart(shuttleEngineState(), key, props.fullscreen === true);
    if (start === "reload") closeNowPlaying(key);
    if (start === "keep") name();
    else load(true);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per player
  }, []);
  const pauseWhen = props.paused === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses the native player when the caller asks (sharing, the row scrolled away)
  useEffect(() => {
    if (pauseWhen && shuttleEngineState()?.key === key && shuttleEngineState()?.playing)
      command(key, "pause");
  }, [pauseWhen, key]);
  const liveDark = live === null ? null : live.dark;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the native player's picture inverted with this project's Dark mode
  useEffect(() => {
    if (video && liveDark !== null && liveDark !== dark) command(key, "dark", dark ? 1 : 0);
  }, [video, liveDark, dark, key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the lock screen's skip buttons the Skip setting
  useEffect(() => {
    shuttleSetSkip(skip);
  }, [skip]);
  const playing = live?.playing === true;
  const reported = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the owner when this file starts or stops playing
  useEffect(() => {
    if (reported.current === playing) return;
    reported.current = playing;
    props.onPlayingChange?.(playing);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- reports changes only
  }, [playing]);

  const t = live?.t ?? left?.t ?? 0;
  const d = live && live.d > 0 ? live.d : meta.d || (left?.d ?? 0);
  const aspect = live && live.width > 0 && live.height > 0 ? live.width / live.height : meta.aspect;

  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const fullscreen = props.fullscreen === true;
  const { chrome } = props;
  const overlay = chrome?.sideways === true ? chrome : null;
  const upright = chrome !== undefined && !chrome.sideways ? chrome : null;

  // The buttons over the picture hide and come back as useIdleControls says, in full screen with the deck and title bar.
  // Inline the deck under the picture stays, and so does its panel.
  const [panel, setPanel] = useState<ShuttlePanel | null>(null);
  const panelOpen = panel !== null;
  const controls = useIdleControls({
    file: key,
    playing,
    held: fullscreen && panelOpen,
    initially: true,
  });
  const { wake } = controls;
  const startable = !fullscreen && live === null;
  // Nothing lies over a picture someone zoomed in on. Audio has no picture to tap them back on.
  const [zoomed, setZoomed] = useState(false);
  const controlsUp = !zoomed && (controls.shown || !video || startable);
  const onZoomed = (next: boolean) => {
    if (next === zoomed) return;
    setZoomed(next);
    if (!next) wake();
    else if (fullscreen) setPanel(null);
  };
  // A use keeps them up for another while. The deck inline doesn't bring them back over a picture cleared for a look.
  const used = () => {
    if (controlsUp) wake();
  };
  const jump = (direction: -1 | 1) => {
    used();
    if (live !== null) command(key, "skip", direction * skip);
    else if (left !== null) load(false, Math.min(Math.max(0, t + direction * skip), d));
  };
  const buffering = live?.buffering === true && playing;
  const { onControlsChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades the full-screen title bar with the controls
  useEffect(() => {
    if (fullscreen) onControlsChange?.(controlsUp);
  }, [fullscreen, controlsUp, onControlsChange]);

  // A short note over the picture on a double-tap, which shows nowhere else while the controls are hidden.
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipRun = useRef<{ at: number; sum: number } | null>(null);
  const doubleTapSkip = (direction: -1 | 1) => {
    if (live === null) return;
    const now = Date.now();
    const run = skipRun.current;
    const sum = run && now - run.at < 1200 ? run.sum + direction * skip : direction * skip;
    skipRun.current = { at: now, sum };
    command(key, "skip", direction * skip);
    const target = Math.min(Math.max(0, live.t + direction * skip), live.d || Infinity);
    setNotice(`${sum < 0 ? "−" : "+"}${Math.abs(sum)} s  ·  ${shuttleClock(target)}`);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 1200);
  };

  // Taps on the picture follow pictureTap. In full screen a swipe down leaves it, unless the picture is zoomed.
  const [drag] = useState(() => new Animated.Value(0));
  const lastTap = useRef<PictureTap | null>(null);
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const gesture = useRef({ controlsUp: true, notTap: false, swiping: false });
  const onTap = useEffectEvent((x: number) => {
    const tap = pictureTap({
      startable,
      zoomed,
      fraction: area !== null && area.width > 0 ? x / area.width : 0.5,
      now: Date.now(),
      last: lastTap.current,
    });
    lastTap.current = tap.last;
    if (tap.action === "start") {
      wake();
      playPause();
    } else if (tap.action === "controls") {
      if (gesture.current.controlsUp) {
        controls.hide();
        if (fullscreen) setPanel(null);
      } else wake();
    }
    if (tap.skip !== 0) doubleTapSkip(tap.skip);
  });
  const onSwipe = useEffectEvent((dy: number, done: boolean) => {
    if (!done) {
      drag.setValue(Math.max(0, dy));
      return;
    }
    if (dy > 90) props.onExitFullscreen?.();
    else Animated.timing(drag, { toValue: 0, duration: 180, useNativeDriver: true }).start();
  });
  const onTouch = useEffectEvent((notTap: boolean) => {
    gesture.current = { controlsUp, notTap, swiping: false };
  });
  const onFingers = useEffectEvent((count: number) => {
    if (count > 1) gesture.current.notTap = true;
  });
  const onMove = useEffectEvent((dx: number, dy: number) => {
    if (!fullscreen || zoomed) return;
    if (!gesture.current.swiping && dy > 12 && dy > Math.abs(dx)) gesture.current.swiping = true;
    if (gesture.current.swiping) onSwipe(dy, false);
  });
  const onRelease = useEffectEvent((touch: NativeTouchEvent, dx: number, dy: number) => {
    if (gesture.current.swiping) onSwipe(gesture.current.notTap ? 0 : dy, true);
    // locationX counts from whichever view was touched; in full screen that can be part of the floating controls.
    else if (!gesture.current.notTap && Math.abs(dx) < 10 && Math.abs(dy) < 10)
      onTap(fullscreen ? touch.pageX : touch.locationX);
  });
  const onCancel = useEffectEvent(() => {
    lastTap.current = null;
    if (gesture.current.swiping) onSwipe(0, true);
  });
  const [picture] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => g.dy > 12 && g.dy > Math.abs(g.dx),
      // A finger that had moved before it came here slid off a button, which is no tap on the picture.
      onPanResponderGrant: (_, g) => onTouch(g.moveX !== 0 || g.moveY !== 0),
      // Nor are two fingers, whether or not they go on to zoom (see ShuttleZoom, which then ends this touch).
      onPanResponderStart: (_, g) => onFingers(g.numberActiveTouches),
      onPanResponderMove: (_, g) => onMove(g.dx, g.dy),
      onPanResponderRelease: (event, g) => onRelease(event.nativeEvent, g.dx, g.dy),
      onPanResponderTerminate: () => onCancel(),
    }),
  );

  const deck = (
    <ShuttleDeck
      kind={props.kind}
      t={t}
      d={d}
      playing={playing}
      rate={live?.rate ?? 1}
      muted={live?.muted === true}
      loop={live?.loop === true}
      dark={dark}
      skip={skip}
      floating={overlay !== null}
      panel={panel}
      fullscreen={fullscreen}
      rotatable={video && canRotateFullscreenVideo}
      onPlayPause={() => {
        used();
        playPause();
      }}
      onJump={jump}
      onSeek={(next) => {
        used();
        if (live === null) load(false, next);
        else command(key, "seek", next);
      }}
      onScrub={used}
      onMute={() => {
        if (live !== null) command(key, "mute", live.muted ? 0 : 1);
      }}
      onRate={(rate) => {
        if (live !== null) command(key, "rate", rate);
      }}
      onLoop={(on) => {
        if (live !== null) command(key, "loop", on ? 1 : 0);
      }}
      onDark={(on) => saveShuttleDark(darkScope.key, on)}
      onSkip={saveShuttleSkip}
      onFullscreen={
        fullscreen ? props.onExitFullscreen : video ? () => setFullscreenOpen(true) : undefined
      }
      onRotate={() => void videoFullscreenOrientation("rotate")}
      onPanel={setPanel}
    />
  );

  const surface =
    ShuttleVideo !== null ? (
      <ShuttleVideo
        playerKey={key}
        source={playbackUrl}
        posterTime={stillAt}
        inverted={video && dark}
        onMetadata={(event) => {
          const { width, height, duration } = event.nativeEvent;
          setMeta({ aspect: width > 0 && height > 0 ? width / height : null, d: duration });
        }}
        style={video ? { flex: 1 } : { width: 0, height: 0 }}
      />
    ) : null;

  // Inside the picture's touch area, so a tap between the buttons counts as a tap on the picture. White on a shade
  // dark enough to read over a white picture.
  const overlayControls =
    overlay !== null ? (
      <>
        {/* Hidden, it leaves the touches there to the picture. */}
        <View pointerEvents="box-none" className="absolute top-0 right-0 left-0">
          {overlay.header}
        </View>
        {controlsUp ? (
          <View
            className="absolute right-0 bottom-0 left-0 pt-2"
            style={{
              paddingLeft: overlay.insets.left,
              paddingRight: overlay.insets.right,
              // The buttons sit on the safe area; their touch areas reach into it.
              paddingBottom: Math.max(overlay.insets.bottom - FLOATING_DECK_REACH, 4),
              experimental_backgroundImage:
                "linear-gradient(to top, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.6) 75%, rgba(0,0,0,0) 100%)",
            }}
          >
            {deck}
          </View>
        ) : null}
      </>
    ) : null;

  const rowFit = area === null ? null : shuttleCenterRowFit({ ...area, aspect });
  // Sideways an open panel covers the middle of the picture.
  const middle =
    overlay !== null && panelOpen ? null : controlsUp && rowFit !== null ? (
      <ShuttleCenterRow
        fit={rowFit}
        playing={playing}
        buffering={buffering}
        skip={skip}
        onPlayPause={() => {
          used();
          playPause();
        }}
        onJump={jump}
      />
    ) : buffering ? (
      <ShuttleSpinner size={rowFit?.play} />
    ) : null;

  // Two fingers zoom the picture alone: what lies over it keeps its size and place.
  const zoomable = (frame?: ViewStyle) => (
    <ShuttleZoom
      picture={surface}
      aspect={aspect}
      frame={frame}
      resetKey={`${key} ${fullscreenOpen}`}
      dragDistance={fullscreen ? 10 : 5}
      zoomed={zoomed}
      onZoomed={onZoomed}
      onFrame={setArea}
    >
      {middle}
      {notice !== null ? (
        <View
          pointerEvents="none"
          className="absolute self-center rounded-md px-2.5 py-1"
          style={{ top: overlay !== null ? "20%" : "11%", backgroundColor: "rgba(16,18,22,0.8)" }}
        >
          <AppText className="font-t3-medium text-sm tabular-nums text-white">{notice}</AppText>
        </View>
      ) : null}
    </ShuttleZoom>
  );
  const pictureArea = video ? (
    <View className="flex-1 overflow-hidden bg-black" {...picture.panHandlers}>
      {zoomable()}
      {overlayControls}
    </View>
  ) : fullscreen ? (
    <View className="flex-1 items-center justify-center">
      {surface}
      <SymbolView name="waveform" size={72} tintColor="#ffffff" type="monochrome" />
      {overlayControls}
    </View>
  ) : (
    surface
  );

  const unavailable = failed ? (
    <View className="absolute inset-0 items-center justify-center gap-1 rounded-[10px] bg-card px-4">
      <AppText className="text-center text-sm text-foreground-muted">
        {video ? <T>Video unavailable</T> : <T>Audio unavailable</T>}
      </AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={video ? gt`Retry video` : gt`Retry audio`}
        onPress={() => void retry()}
        className="min-h-11 justify-center px-4"
      >
        <AppText className="text-sm font-t3-medium text-foreground">
          <T>Retry</T>
        </AppText>
      </Pressable>
    </View>
  ) : null;

  const fullscreenPlayer = fullscreenOpen ? (
    <ShuttleFullscreen
      uri={uri}
      kind={props.kind}
      title={props.title}
      environmentId={props.environmentId ?? null}
      actionsSource={props.actionsSource}
      cacheKey={key}
      resolveUri={props.resolveUri}
      aspect={aspect}
      autoPlay={false}
      onExit={() => setFullscreenOpen(false)}
    />
  ) : null;

  if (props.layout === "fill") {
    return (
      <Animated.View
        style={[
          { flex: 1 },
          props.style,
          fullscreen ? { transform: [{ translateY: drag }] } : null,
        ]}
      >
        {overlay !== null ? (
          pictureArea
        ) : upright !== null ? (
          <UprightScreen
            chrome={upright}
            aspect={aspect}
            deck={deck}
            deckShown={controlsUp}
            touches={picture.panHandlers}
            unavailable={unavailable}
            picture={zoomable}
          />
        ) : (
          <FillColumn
            aspect={video ? aspect : null}
            deck={deck}
            deckShown={!fullscreen || controlsUp}
          >
            {pictureArea}
          </FillColumn>
        )}
        {upright === null ? unavailable : null}
        {fullscreenPlayer}
      </Animated.View>
    );
  }
  return (
    <IntrinsicColumn
      style={props.style}
      kind={props.kind}
      aspect={aspect}
      maxPictureHeight={props.maxPictureHeight ?? 480}
      picture={pictureArea}
      deck={deck}
      overlay={
        <>
          {unavailable}
          {fullscreenPlayer}
        </>
      }
    />
  );
}

/**
 * A player in a column: the picture at the video's shape (16:9 until known), as wide as the column allows. One narrower
 * than the deck's buttons is centred on black over them.
 */
function IntrinsicColumn(props: {
  readonly style?: StyleProp<ViewStyle>;
  readonly kind: ShuttlePlayerKind;
  readonly aspect: number | null;
  readonly maxPictureHeight: number;
  readonly picture: ReactNode;
  readonly deck: ReactNode;
  readonly overlay: ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState<number | null>(null);
  const aspect = props.aspect ?? 16 / 9;
  const available = width ?? 0;
  const pictureHeight = Math.min(available / aspect, props.maxPictureHeight);
  const cardWidth = Math.floor(
    Math.min(
      available,
      Math.max(pictureHeight * aspect, shuttleVideoDeckButtons({ rotate: false, fontScale })),
    ),
  );
  return (
    <View
      style={[{ width: "100%" }, props.style]}
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
    >
      <View
        className="overflow-hidden rounded-[10px] bg-card"
        style={{
          width: props.kind === "audio" || width === null ? "100%" : cardWidth,
          minHeight: props.kind === "audio" ? SHUTTLE_DEFAULT_DECK.audio : undefined,
        }}
      >
        {props.kind === "video" ? (
          <View style={{ height: width === null ? 0 : Math.round(pictureHeight) }}>
            {props.picture}
          </View>
        ) : (
          props.picture
        )}
        {props.deck}
      </View>
      {props.overlay}
    </View>
  );
}

/**
 * A video full screen, upright: the picture centred with the deck right under it. Zoomed, it spreads over the whole
 * screen, with both hidden. It takes touches all over the screen, so a tap beside the picture, or between the buttons of the
 * deck and title bar, hides or shows the controls too.
 */
function UprightScreen(props: {
  readonly chrome: { readonly insets: EdgeInsets; readonly header: ReactNode };
  readonly aspect: number | null;
  readonly deck: ReactNode;
  readonly deckShown: boolean;
  readonly touches: ViewProps;
  readonly unavailable: ReactNode;
  /** Draws the picture at this place on the screen. */
  readonly picture: (place: ViewStyle) => ReactNode;
}) {
  const { insets, header } = props.chrome;
  const [screen, setScreen] = useState({ width: 0, height: 0 });
  // One title line's until measured.
  const [headerHeight, setHeaderHeight] = useState(insets.top + 56);
  const [deckHeight, setDeckHeight] = useState<number>(SHUTTLE_DEFAULT_DECK.video);
  const place = shuttleUprightPicture({
    screen,
    top: headerHeight,
    bottom: Math.max(insets.bottom, 8),
    side: 8,
    deckHeight,
    aspect: props.aspect,
  });
  return (
    <View
      className="flex-1"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setScreen({ width, height });
      }}
      {...props.touches}
    >
      {props.picture({ position: "absolute", ...place })}
      <View
        className="absolute"
        style={{
          left: place.left,
          width: place.width,
          top: place.top + place.height,
          opacity: props.deckShown ? 1 : 0,
        }}
        pointerEvents={props.deckShown ? "auto" : "none"}
        onLayout={(event) => setDeckHeight(event.nativeEvent.layout.height)}
      >
        {props.deck}
      </View>
      {props.unavailable}
      <View
        pointerEvents="box-none"
        className="absolute top-0 right-0 left-0"
        onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}
      >
        {header}
      </View>
    </View>
  );
}

/** A view filled by a player (and audio full screen, upright): the picture at its shape with the deck under it. */
function FillColumn(props: {
  readonly aspect: number | null;
  readonly deck: ReactNode;
  readonly deckShown: boolean;
  readonly children: ReactNode;
}) {
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [deckHeight, setDeckHeight] = useState<number>(SHUTTLE_DEFAULT_DECK.video);
  const aspect = props.aspect ?? 16 / 9;
  const pictureHeight =
    box === null ? 0 : Math.max(0, Math.min(box.width / aspect, box.height - deckHeight));
  return (
    <View
      style={{ flex: 1, justifyContent: "center" }}
      onLayout={(event) =>
        setBox({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })
      }
    >
      <View style={{ height: Math.round(pictureHeight) }}>{props.children}</View>
      <View
        style={{ opacity: props.deckShown ? 1 : 0 }}
        pointerEvents={props.deckShown ? "auto" : "none"}
        onLayout={(event) => setDeckHeight(event.nativeEvent.layout.height)}
      >
        {props.deck}
      </View>
    </View>
  );
}

function ModalInsets(props: { readonly children: (insets: EdgeInsets) => ReactNode }) {
  return props.children(useSafeAreaInsets());
}

/**
 * The full-screen Shuttle player (the app's own screen, not AVKit's): the same native playback as the inline player, so
 * opening and closing it never stops the sound. Sideways the picture takes the whole screen with the controls floating
 * over it. On iPhone a wide video opens sideways, Rotate turns the screen, both even under the rotation lock, and closing
 * returns to portrait.
 */
export function ShuttleFullscreen(props: {
  /** Null while the file's URL is being minted. */
  readonly uri: string | null;
  readonly kind: ShuttlePlayerKind;
  readonly failed?: boolean;
  readonly title: string;
  readonly environmentId: string | null;
  readonly actionsSource?: MediaActionsSource;
  readonly cacheKey: string;
  readonly resolveUri?: () => Promise<string | null>;
  /** The picture's shape, when the opener knows it before the player does. */
  readonly aspect?: number | null;
  /** Starts playing unless its file already plays (default true: a link or tile opened full screen). */
  readonly autoPlay?: boolean;
  /** Leaves the viewer; the file plays on (or stays paused) in the now-playing bar unless × closed it. */
  readonly onExit: () => void;
}) {
  const gt = useGT();
  // The viewer's own size: React Native's window size can stay portrait when only the interface turns (Rotate under the
  // rotation lock), which left the sideways picture in the portrait layout.
  const screen = useWindowDimensions();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const { width, height } = size ?? screen;
  const video = props.kind === "video";
  // A wide video is presented sideways, so neither it nor the thread behind it is seen turning. That needs the iPhone to
  // allow landscape first. One whose shape is known only later turns when it is, unless the screen has turned by then.
  const engineAspect = useShuttleAspect(props.cacheKey);
  const wide = canRotateFullscreenVideo && video && (engineAspect ?? props.aspect ?? 0) > 1;
  const [presentsSideways] = useState(wide);
  const [mayPresent, setMayPresent] = useState(!canRotateFullscreenVideo);
  const [presented, setPresented] = useState(false);
  const turned = useRef(false);
  // The size is still the upright one while a sideways viewer fades in.
  const sidewaysAhead =
    presentsSideways && !presented
      ? {
          width: Math.max(screen.width, screen.height),
          height: Math.min(screen.width, screen.height),
        }
      : null;
  const landscape = sidewaysAhead !== null || width > height;
  const exits = viewerExits({
    key: props.cacheKey,
    closePlayer: closeNowPlaying,
    onExit: props.onExit,
  });
  // Before anything else: stopping the player already takes the viewer away when it was opened from the pill.
  const leave = (exit: () => void) => () => void videoFullscreenOrientation("leave").then(exit);
  const close = leave(exits.close);
  const minimize = leave(exits.minimize);
  const media = useMediaActions(props.actionsSource, minimize);
  // The player draws the title bar over itself. An audio file's upright one stays above the player.
  const ownChrome = props.uri !== null && (landscape || video);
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
    let open = true;
    fullscreenVideoOpened();
    void videoFullscreenOrientation("open").then(() => {
      if (open) setMayPresent(true);
    });
    return () => {
      open = false;
      fullscreenVideoClosed();
      void videoFullscreenOrientation("close");
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- turns the iPhone's screen once per opening
  useEffect(() => {
    if (!presented || turned.current) return;
    if (landscape && !presentsSideways) turned.current = true;
    else if (wide) {
      turned.current = true;
      void videoFullscreenOrientation("landscape");
    }
  }, [presented, landscape, presentsSideways, wide]);

  const header = (insets: EdgeInsets) => (
    <Animated.View
      pointerEvents={chromeShown ? "auto" : "none"}
      style={[
        { opacity: chrome, paddingTop: insets.top },
        landscape
          ? { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: 16 }
          : null,
      ]}
    >
      {landscape ? (
        // A plain View: Animated.View drops experimental_backgroundImage. Fades out like the deck's own shade.
        <View
          pointerEvents="none"
          className="absolute inset-0"
          style={{
            experimental_backgroundImage:
              "linear-gradient(to bottom, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.6) 60%, rgba(0,0,0,0) 100%)",
          }}
        />
      ) : null}
      <MediaPreviewHeader
        title={props.title}
        media={media}
        compact={landscape}
        showSource={false}
        closeAccessibilityLabel={gt`Close player`}
        onClose={close}
      />
    </Animated.View>
  );

  return (
    <Modal
      visible={mayPresent}
      animationType="fade"
      presentationStyle="fullScreen"
      supportedOrientations={
        presentsSideways && !presented
          ? ["landscape-left", "landscape-right"]
          : ["portrait", "landscape-left", "landscape-right"]
      }
      onShow={() => setPresented(true)}
      onRequestClose={minimize}
      statusBarTranslucent
    >
      {/* A Modal is its own window: it needs its own gestures, and its insets follow its rotation only with a provider
          inside it. */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <ModalInsets>
            {(insets) => (
              <View
                className={sidewaysAhead === null ? "flex-1 bg-black" : "bg-black"}
                style={
                  sidewaysAhead ??
                  (ownChrome || landscape ? null : { paddingBottom: Math.max(insets.bottom, 8) })
                }
                onLayout={(event) => {
                  const { width, height } = event.nativeEvent.layout;
                  setSize({ width, height });
                }}
              >
                {ownChrome ? null : header(insets)}
                <View className={ownChrome || landscape ? "flex-1" : "flex-1 px-2"}>
                  {props.uri !== null ? (
                    <ShuttlePlayer
                      uri={props.uri}
                      kind={props.kind}
                      title={props.title}
                      environmentId={props.environmentId}
                      layout="fill"
                      fullscreen
                      chrome={
                        ownChrome
                          ? { sideways: landscape, insets, header: header(insets) }
                          : undefined
                      }
                      autoPlay={props.autoPlay !== false}
                      cacheKey={props.cacheKey}
                      paused={media.sharing}
                      resolveUri={props.resolveUri}
                      onExitFullscreen={minimize}
                      onControlsChange={showChrome}
                    />
                  ) : (
                    <View className="flex-1 items-center justify-center gap-3 px-6">
                      {props.failed ? (
                        <AppText className="text-center text-sm text-white/80">
                          {video ? (
                            <T>Could not load this video. Check the connection and try again.</T>
                          ) : (
                            <T>Audio unavailable</T>
                          )}
                        </AppText>
                      ) : (
                        <AppActivityIndicator
                          color="#ffffff"
                          accessibilityLabel={video ? gt`Loading video` : gt`Loading audio`}
                        />
                      )}
                    </View>
                  )}
                </View>
              </View>
            )}
          </ModalInsets>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}
