import { NavigationContainerRefContext } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";
import {
  GestureDetector,
  usePanGesture,
  type PanGestureConfig,
} from "react-native-gesture-handler";
import { useKeyboardState, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  runOnJS,
  runOnUI,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { rootNavigationRef } from "../../lib/rootNavigation";
import {
  cornerAfterRelease,
  cornerPosition,
  FLOATING_CORNERS,
  FLOATING_PILL_SIZE,
  floatingOpenBox,
  floatingPlayerSize,
  type FloatingCorner,
  type FloatingGeometry,
  type FloatingPoint,
  type FloatingSize,
} from "./floatingPlayerGeometry";
import {
  floatingPlayerSurroundings,
  subscribeFloatingPlayerSurroundings,
} from "./floatingPlayerStore";
import { useVideoFloats } from "./floatingPlayerSurroundings";
import { NowPlayingCard } from "./NowPlayingBar";
import { NowPlayingFullscreen } from "./NowPlayingFullscreen";
import { PlayerPinch } from "./PlayerPinch";
import {
  closeNowPlaying,
  toggleNowPlaying,
  useNowPlaying,
  useNowPlayingAspect,
  useNowPlayingIsBuffering,
  useNowPlayingIsPlaying,
  type NowPlayingItem,
} from "./nowPlaying";
import { saveShuttleDark, useShuttleDark } from "./shuttleDark";
import { ShuttleDeck, ShuttleSpinner, type ShuttlePanel } from "./ShuttleDeck";
import { command, useShuttleEngine } from "./shuttleEngine";
import { SHUTTLE_DEFAULT_DECK, shuttleDarkScope } from "./shuttlePlayerHost";
import { saveShuttleSkip, useShuttleSkip } from "./shuttleSettings";
import { ShuttleVideo } from "./ShuttleVideoView";
import { useIdleControls } from "./useIdleControls";

const SPRING = { stiffness: 260, damping: 27, mass: 1, reduceMotion: ReduceMotion.System } as const;
const FADE = { duration: 160, reduceMotion: ReduceMotion.System } as const;
const GROW = { duration: 220, reduceMotion: ReduceMotion.System } as const;
// The inline player it left, or the one just opened, has said by now whether it shows.
const APPEAR_DELAY_MS = 200;
// Closing full screen detaches its video layer, and iOS leaves the remaining ones black until it reconnects the player.
const AFTER_FULLSCREEN_DELAY_MS = 650;
const STILL = { x: 0, y: 0 };

/**
 * The current video floating over the app on iPad, as in YouTube: dragged between the window's corners, with the Shuttle
 * deck on a tap and a pinch to the now-playing pill. Mounted once above every screen, so moving about the app neither
 * restarts nor moves it. Audio, iPhone and narrow windows keep the docked pill.
 */
export function FloatingVideoPlayer() {
  const item = useNowPlaying();
  const floats = useVideoFloats();
  // Kept here, where nothing unmounts it: the next video opens in the corner the last one was left in.
  const [corner, setCorner] = useState<FloatingCorner>("bottomRight");
  const [fullscreen, setFullscreen] = useState<NowPlayingItem | null>(null);
  // The video pinched into the pill; once it is closed or replaced, the next one floats as usual.
  const [pill, setPill] = useState<string | null>(null);
  if (pill !== null && item?.key !== pill) setPill(null);
  const [window, setWindow] = useState<FloatingSize | null>(null);
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-0"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setWindow({ width, height });
      }}
    >
      {floats && item !== null && window !== null ? (
        <FloatingPicture
          item={item}
          window={window}
          corner={corner}
          minimized={pill === item.key}
          covered={fullscreen !== null}
          onMinimized={(minimized) => setPill(minimized ? item.key : null)}
          onCorner={setCorner}
          onOpen={() => setFullscreen(item)}
        />
      ) : null}
      {fullscreen !== null ? (
        // This sits beside the navigator, not in it; the viewer's file actions look the navigator up.
        <NavigationContainerRefContext value={rootNavigationRef}>
          <NowPlayingFullscreen item={fullscreen} onExit={() => setFullscreen(null)} />
        </NavigationContainerRefContext>
      ) : null}
    </View>
  );
}

function FloatingPicture(props: {
  readonly item: NowPlayingItem;
  readonly window: FloatingSize;
  readonly corner: FloatingCorner;
  /** Pinched into the pill. */
  readonly minimized: boolean;
  readonly onMinimized: (minimized: boolean) => void;
  /** Full screen is up, or still closing. */
  readonly covered: boolean;
  readonly onCorner: (corner: FloatingCorner) => void;
  readonly onOpen: () => void;
}) {
  const { item, window, corner, minimized, onCorner } = props;
  const gt = useGT();
  const playing = useNowPlayingIsPlaying();
  const buffering = useNowPlayingIsBuffering();
  const size = floatingPlayerSize(useNowPlayingAspect());
  const darkKey = shuttleDarkScope(item.scope).key;
  const dark = useShuttleDark(darkKey) === true;
  const [scrubbing, setScrubbing] = useState(false);
  const [panel, setPanel] = useState<ShuttlePanel | null>(null);
  const controls = useIdleControls({
    file: item.key,
    playing,
    held: scrubbing || panel !== null,
    initially: false,
  });
  // VoiceOver can't tap the picture to bring them back, so they never leave under it.
  const controlsShown = useScreenReader() || controls.shown;
  if (!controlsShown && panel !== null) setPanel(null);
  const insets = useSafeAreaInsets();
  const surroundings = useSyncExternalStore(
    subscribeFloatingPlayerSurroundings,
    floatingPlayerSurroundings,
  );
  const { covered } = props;
  const shown = !covered && !surroundings.inline.includes(item.key);
  const pictureShown = shown && !minimized;
  const keyboard = useKeyboardState((state) => state.height);
  const [deckHeight, setDeckHeight] = useState<number>(SHUTTLE_DEFAULT_DECK.video);
  const { obstacles } = surroundings;
  const open = floatingOpenBox({ window, insets, size, obstacles }, corner, keyboard, deckHeight);
  const resting = minimized ? FLOATING_PILL_SIZE : size;
  const { width, height, picture } =
    controlsShown && !minimized ? open : { ...resting, picture: resting.height };
  const placement = useFloatingPlacement({
    geometry: { window, insets, size: { width, height }, obstacles },
    picture,
    corner,
    onCorner,
  });
  const opacity = useSharedValue(0);
  const before = useRef({ covered: false, shown: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades the picture on the UI thread as the inline player or the pill takes over or leaves
  useLayoutEffect(() => {
    const { covered: wasCovered, shown: wasShown } = before.current;
    before.current = { covered, shown };
    const delay = wasCovered ? AFTER_FULLSCREEN_DELAY_MS : wasShown ? 0 : APPEAR_DELAY_MS;
    opacity.set(pictureShown ? withDelay(delay, withTiming(1, FADE)) : withTiming(0, FADE));
  }, [covered, opacity, shown, pictureShown]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const closeOpacity = useDerivedValue(() => withTiming(controlsShown ? 1 : 0, FADE));
  const closeFade = useAnimatedStyle(() => ({ opacity: closeOpacity.value }));
  const cornerLabels: Record<FloatingCorner, string> = {
    topLeft: gt`Move to the top left`,
    topRight: gt`Move to the top right`,
    bottomLeft: gt`Move to the bottom left`,
    bottomRight: gt`Move to the bottom right`,
  };
  const moves = FLOATING_CORNERS.filter((name) => name !== corner).map((name) => ({
    name,
    label: cornerLabels[name],
  }));
  const move = (name: string) => {
    const next = FLOATING_CORNERS.find((other) => other === name);
    if (next !== undefined) placement.moveTo(next);
  };
  const setMinimized = (next: boolean) => {
    if (next) controls.hide();
    props.onMinimized(next);
  };
  if (ShuttleVideo === null) return null;
  return (
    <Animated.View
      pointerEvents={shown ? "box-none" : "none"}
      accessibilityElementsHidden={!shown}
      className="absolute top-0 left-0"
      style={placement.style}
    >
      <PlayerPinch
        active={shown}
        spreads={minimized}
        onPinched={() => setMinimized(!minimized)}
        style={{ flex: 1 }}
      >
        {minimized && shown ? (
          // Under the fading picture, and never itself faded: that stops the card's glass from drawing.
          <GestureDetector gesture={placement.pillGesture}>
            <View
              collapsable={false}
              className={`absolute right-0 left-0 ${corner.startsWith("top") ? "top-0" : "bottom-0"}`}
            >
              <NowPlayingCard
                item={item}
                hereThreadId={obstacles.find((bar) => bar.threadId !== undefined)?.threadId ?? null}
                floating={{
                  onRestore: () => setMinimized(false),
                  onFullscreen: props.onOpen,
                  actions: moves,
                  onAction: move,
                }}
              />
            </View>
          </GestureDetector>
        ) : null}
        {/* Stays mounted behind the pill: a new video layer would come back black. */}
        <Animated.View
          pointerEvents={pictureShown ? "box-none" : "none"}
          accessibilityElementsHidden={!pictureShown}
          className="absolute inset-0 rounded-[6px] bg-black"
          style={[{ boxShadow: "0 4px 18px rgba(0,0,0,0.35)" }, fade]}
        >
          <View className="flex-1 overflow-hidden rounded-[6px] bg-card">
            {/* Behind the picture, at the foot: growing uncovers it, and an open panel leaves the buttons where they are. */}
            <View
              pointerEvents={controlsShown ? "auto" : "none"}
              accessibilityElementsHidden={!controlsShown}
              className="absolute right-0 bottom-0 left-0"
              onLayout={(event) => setDeckHeight(Math.round(event.nativeEvent.layout.height))}
              onTouchEnd={controls.wake}
            >
              <FloatingDeck
                playerKey={item.key}
                follow={controlsShown && pictureShown}
                dark={dark}
                maxHeight={open.deckMax}
                panel={panel}
                onPanel={setPanel}
                onScrub={(t) => setScrubbing(t !== null)}
                onDark={(on) => saveShuttleDark(darkKey, on)}
                onFullscreen={props.onOpen}
              />
            </View>
            {/* Only the picture drags the player, so a slide along the seek line never moves it. */}
            <GestureDetector gesture={placement.gesture}>
              <Animated.View
                collapsable={false}
                className="bg-black"
                style={placement.pictureStyle}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Open ${{ title: item.title }} full screen`}
                  // Without this VoiceOver would tap the picture, which only shows and hides the deck.
                  onAccessibilityTap={props.onOpen}
                  accessibilityActions={[
                    { name: "minimize", label: gt`Minimize to the audio bar` },
                    ...moves,
                  ]}
                  onAccessibilityAction={({ nativeEvent }) => {
                    if (nativeEvent.actionName === "minimize") setMinimized(true);
                    else move(nativeEvent.actionName);
                  }}
                  onPress={controls.shown ? controls.hide : controls.wake}
                  className="flex-1 items-center"
                >
                  <ShuttleVideo
                    playerKey={item.key}
                    source=""
                    posterTime={0}
                    inverted={dark}
                    style={{ flex: 1, width: size.width }}
                  />
                </Pressable>
                {buffering ? <ShuttleSpinner /> : null}
                <Animated.View
                  pointerEvents={controlsShown ? "box-none" : "none"}
                  accessibilityElementsHidden={!controlsShown}
                  className="absolute top-0 right-0"
                  style={closeFade}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Close player`}
                    onPress={() => closeNowPlaying(item.key)}
                    className="size-[44px] items-center justify-center active:opacity-70"
                  >
                    <View
                      className="size-[36px] items-center justify-center rounded-full"
                      style={{ backgroundColor: "rgba(16,18,22,0.6)" }}
                    >
                      <SymbolView
                        name="xmark"
                        size={15}
                        weight="semibold"
                        tintColor="#ffffff"
                        type="monochrome"
                      />
                    </View>
                  </Pressable>
                </Animated.View>
              </Animated.View>
            </GestureDetector>
          </View>
        </Animated.View>
      </PlayerPinch>
    </Animated.View>
  );
}

/** The embed's deck on the current item: the only part that renders as the film plays, and only while it shows. */
function FloatingDeck(props: {
  readonly playerKey: string;
  readonly follow: boolean;
  readonly dark: boolean;
  readonly maxHeight: number;
  readonly panel: ShuttlePanel | null;
  readonly onPanel: (panel: ShuttlePanel | null) => void;
  readonly onScrub: (t: number | null) => void;
  readonly onDark: (on: boolean) => void;
  readonly onFullscreen: () => void;
}) {
  const { playerKey } = props;
  const live = useShuttleEngine(playerKey, props.follow);
  const skip = useShuttleSkip();
  return (
    <ShuttleDeck
      kind="video"
      t={live?.t ?? 0}
      d={live?.d ?? 0}
      playing={live?.playing === true}
      rate={live?.rate ?? 1}
      muted={live?.muted === true}
      loop={live?.loop === true}
      dark={props.dark}
      skip={skip}
      floating={false}
      fullscreen={false}
      rotatable={false}
      maxHeight={props.maxHeight}
      panel={props.panel}
      onPanel={props.onPanel}
      onPlayPause={toggleNowPlaying}
      onJump={(direction) => command(playerKey, "skip", direction * skip)}
      onSeek={(t) => command(playerKey, "seek", t)}
      onScrub={props.onScrub}
      onMute={() => command(playerKey, "mute", live?.muted === true ? 0 : 1)}
      onRate={(rate) => command(playerKey, "rate", rate)}
      onLoop={(on) => command(playerKey, "loop", on ? 1 : 0)}
      onDark={props.onDark}
      onSkip={saveShuttleSkip}
      onFullscreen={props.onFullscreen}
      onRotate={() => {}}
    />
  );
}

function useScreenReader() {
  const [on, setOn] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows VoiceOver being turned on and off
  useEffect(() => {
    const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", setOn);
    void AccessibilityInfo.isScreenReaderEnabled().then(setOn);
    return () => subscription.remove();
  }, []);
  return on;
}

function windowChanged(from: FloatingGeometry, to: FloatingGeometry) {
  "worklet";
  return from.window.width !== to.window.width || from.window.height !== to.window.height;
}

/**
 * The picture rests at its corner plus an offset: the finger's while dragged, otherwise springing to nothing. So a new
 * corner, a taller composer or the keyboard only changes where it rests, and everything runs on the UI thread. It grows
 * and shrinks (`box`) with the edges at its corner staying put.
 */
function useFloatingPlacement(props: {
  readonly geometry: FloatingGeometry;
  /** How much of the height is the picture; the deck has the rest. */
  readonly picture: number;
  readonly corner: FloatingCorner;
  readonly onCorner: (corner: FloatingCorner) => void;
}) {
  const { onCorner } = props;
  const keyboard = useReanimatedKeyboardAnimation();
  const geometry = useSharedValue(props.geometry);
  const corner = useSharedValue(props.corner);
  const box = useSharedValue({ ...props.geometry.size, picture: props.picture });
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const dragging = useSharedValue(false);
  const grabbedAt = useSharedValue<FloatingPoint>(STILL);
  const rest = useDerivedValue(() =>
    cornerPosition(geometry.value, corner.value, Math.max(0, -keyboard.height.value), box.value),
  );

  const settle = (
    nextGeometry: FloatingGeometry,
    nextCorner: FloatingCorner,
    velocity: FloatingPoint,
  ) => {
    "worklet";
    const height = Math.max(0, -keyboard.height.value);
    const from = cornerPosition(geometry.value, corner.value, height, box.value);
    const to = cornerPosition(nextGeometry, nextCorner, height, box.value);
    const resized = windowChanged(geometry.value, nextGeometry);
    const x = offsetX.value + from.x - to.x;
    const y = offsetY.value + from.y - to.y;
    geometry.set(nextGeometry);
    corner.set(nextCorner);
    // A turned or resized window is laid out anew: be at the corner at once, not flying in from the old one.
    offsetX.set(resized ? 0 : x);
    offsetY.set(resized ? 0 : y);
    if (resized || dragging.value) return;
    offsetX.set(withSpring(0, { ...SPRING, velocity: velocity.x }));
    offsetY.set(withSpring(0, { ...SPRING, velocity: velocity.y }));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a new window size, bar or picture shape to the UI thread, which owns the position
  useLayoutEffect(() => {
    runOnUI((next: FloatingGeometry, picture: number) => {
      "worklet";
      const to = { ...next.size, picture };
      const resized = windowChanged(geometry.value, next);
      settle(next, corner.value, STILL);
      box.set(resized ? to : withTiming(to, GROW));
    })(props.geometry, props.picture);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the worklet only reads shared values
  }, [props.geometry, props.picture]);

  const drag: PanGestureConfig = {
    minDistance: 8,
    maxPointers: 1,
    onActivate: (event) => {
      "worklet";
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      dragging.set(true);
      grabbedAt.set({
        x: rest.value.x + offsetX.value - event.translationX,
        y: rest.value.y + offsetY.value - event.translationY,
      });
    },
    onUpdate: (event) => {
      "worklet";
      if (!dragging.value) return;
      offsetX.set(grabbedAt.value.x + event.translationX - rest.value.x);
      offsetY.set(grabbedAt.value.y + event.translationY - rest.value.y);
    },
    onDeactivate: (event) => {
      "worklet";
      dragging.set(false);
      const velocity = event.canceled ? STILL : { x: event.velocityX, y: event.velocityY };
      const next = cornerAfterRelease(
        geometry.value,
        Math.max(0, -keyboard.height.value),
        { x: rest.value.x + offsetX.value, y: rest.value.y + offsetY.value },
        velocity,
      );
      settle(geometry.value, next, velocity);
      runOnJS(onCorner)(next);
    },
  };
  // A gesture belongs to one view, and the picture and the pill are two.
  const gesture = usePanGesture(drag);
  const pillGesture = usePanGesture(drag);

  const style = useAnimatedStyle(() => ({
    width: box.value.width,
    height: box.value.height,
    transform: [
      { translateX: rest.value.x + offsetX.value },
      { translateY: rest.value.y + offsetY.value },
    ],
  }));

  const pictureStyle = useAnimatedStyle(() => ({ height: box.value.picture }));

  return {
    gesture,
    pillGesture,
    style,
    pictureStyle,
    moveTo: (next: FloatingCorner) => {
      onCorner(next);
      runOnUI(() => {
        "worklet";
        settle(geometry.value, next, STILL);
      })();
    },
  };
}
