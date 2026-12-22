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
import { isPresentedRoute } from "../../native/workspace-stack-projection";
import {
  dockFrame,
  FLOATING_CORNERS,
  FLOATING_PILL_SIZE,
  floatingOpenBox,
  floatingPlayerSize,
  PLACE_SPRING,
  placeAfterRelease,
  restPosition,
  type FloatingCorner,
  type FloatingGeometry,
  type FloatingObstacle,
  type FloatingPlace,
  type FloatingPoint,
  type FloatingSize,
} from "./floatingPlayerGeometry";
import {
  floatingPlayerSurroundings,
  setFloatingPillDocked,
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
import { ShuttleNotice, useCopyFrame, useShuttleNotice } from "./ShuttleNotice";
import { saveShuttleSkip, useShuttleSkip } from "./shuttleSettings";
import { ShuttleVideo } from "./ShuttleVideoView";
import { useIdleControls } from "./useIdleControls";

const SPRING = { ...PLACE_SPRING, reduceMotion: ReduceMotion.System } as const;
const FADE = { duration: 160, reduceMotion: ReduceMotion.System } as const;
const GROW = { duration: 220, reduceMotion: ReduceMotion.System } as const;
// The inline player it left, or the one just opened, has said by now whether it shows.
const APPEAR_DELAY_MS = 200;
// Closing full screen detaches its video layer, and iOS leaves the remaining ones black until it reconnects the player.
const AFTER_FULLSCREEN_DELAY_MS = 650;
const STILL = { x: 0, y: 0 };
const PILL_BOX = { ...FLOATING_PILL_SIZE, picture: FLOATING_PILL_SIZE.height };

/**
 * The current video floating over the app on iPad, as in YouTube: dragged between the window's corners, with the Shuttle
 * deck on a tap, a spread of two fingers to full screen and a pinch to the now-playing pill, which also docks to a
 * thread's composer. Mounted once above every screen, so moving about the app neither restarts nor moves it. Audio,
 * iPhone and narrow windows keep the plain bar.
 */
export function FloatingVideoPlayer() {
  const item = useNowPlaying();
  const floats = useVideoFloats();
  // Kept here, where nothing unmounts it: the next video opens in the corner the last one was left in.
  const [corner, setCorner] = useState<FloatingCorner>("bottomRight");
  const [fullscreen, setFullscreen] = useState<NowPlayingItem | null>(null);
  // The video pinched into the pill; once it is closed or replaced, the next one floats as usual.
  const [pill, setPill] = useState<{ readonly key: string; readonly docked: boolean } | null>(null);
  if (pill !== null && item?.key !== pill.key) setPill(null);
  const onPlace = (place: FloatingPlace) => {
    if (place !== "dock") setCorner(place);
    setPill((current) => current && { ...current, docked: place === "dock" });
  };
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
          minimized={pill?.key === item.key}
          docked={pill?.key === item.key && pill.docked}
          covered={fullscreen !== null}
          onMinimized={(minimized) => setPill(minimized ? { key: item.key, docked: false } : null)}
          onPlace={onPlace}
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
  /** The pill belongs on a thread's composer; it waits in its corner on a screen without one. */
  readonly docked: boolean;
  readonly onMinimized: (minimized: boolean) => void;
  /** Full screen is up, or still closing. */
  readonly covered: boolean;
  readonly onPlace: (place: FloatingPlace) => void;
  readonly onOpen: () => void;
}) {
  const { item, window, corner, minimized, docked, onPlace } = props;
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
  const { notice, show } = useShuttleNotice();
  const { video, copyFrame } = useCopyFrame(show);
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
  const composer = obstacles.find((bar) => bar.threadId !== undefined) ?? null;
  const heldComposer = useHeldComposer(composer);
  const dock = minimized ? heldComposer : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the threads, mounted outside this tree, to keep the pill's place free
  useLayoutEffect(() => {
    setFloatingPillDocked(docked);
    return () => setFloatingPillDocked(false);
  }, [docked]);
  const surrounds = { window, insets, size, obstacles, dock };
  const open = floatingOpenBox(surrounds, corner, keyboard, deckHeight);
  const place = docked && dock !== null ? "dock" : corner;
  const resting = !minimized
    ? size
    : place === "dock" && dock !== null
      ? dockedSize(surrounds, dock)
      : FLOATING_PILL_SIZE;
  const { width, height, picture } =
    controlsShown && !minimized ? open : { ...resting, picture: resting.height };
  const placement = useFloatingPlacement({
    geometry: { ...surrounds, size: { width, height } },
    picture,
    place,
    onPlace,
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
  const labels: Record<FloatingPlace, string> = {
    topLeft: gt`Move to the top left`,
    topRight: gt`Move to the top right`,
    bottomLeft: gt`Move to the bottom left`,
    bottomRight: gt`Move to the bottom right`,
    dock: gt`Dock to the message box`,
  };
  const places: FloatingPlace[] =
    dock === null ? [...FLOATING_CORNERS] : ["dock", ...FLOATING_CORNERS];
  const moves = places
    .filter((name) => name !== place)
    .map((name) => ({ name, label: labels[name] }));
  const move = (name: string) => {
    const next = places.find((other) => other === name);
    if (next !== undefined) onPlace(next);
  };
  const setMinimized = (next: boolean) => {
    if (next) controls.hide();
    props.onMinimized(next);
  };
  if (ShuttleVideo === null) return null;
  return (
    <>
      {dock !== null ? (
        <Animated.View
          pointerEvents="none"
          className="absolute top-0 left-0 rounded-full border-2 border-primary bg-primary/10"
          style={placement.dockStyle}
        />
      ) : null}
      <Animated.View
        pointerEvents={shown ? "box-none" : "none"}
        accessibilityElementsHidden={!shown}
        className="absolute top-0 left-0"
        style={placement.style}
      >
        <PlayerPinch
          active={shown}
          closes={!minimized}
          onPinched={({ nativeEvent }) => {
            // One spread is one step: from the pill to the player, or from the player to full screen.
            if (minimized || !nativeEvent.spread) setMinimized(!minimized);
            else props.onOpen();
          }}
          style={{ flex: 1 }}
        >
          {minimized && shown ? (
            // Under the fading picture, and never itself faded: that stops the card's glass from drawing.
            <GestureDetector gesture={placement.pillGesture}>
              <View
                collapsable={false}
                className={`absolute right-0 left-0 ${place.startsWith("top") ? "top-0" : "bottom-0"}`}
              >
                <NowPlayingCard
                  item={item}
                  hereThreadId={composer?.threadId ?? null}
                  floating={{
                    onRestore: () => setMinimized(false),
                    onFullscreen: props.onOpen,
                  }}
                  moves={{ actions: moves, onAction: move }}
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
                  onCopyFrame={copyFrame}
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
                      ref={video}
                      playerKey={item.key}
                      source=""
                      posterTime={0}
                      inverted={dark}
                      style={{ flex: 1, width: size.width }}
                    />
                  </Pressable>
                  {buffering ? <ShuttleSpinner /> : null}
                  {notice !== null ? <ShuttleNotice text={notice} /> : null}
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
    </>
  );
}

const DOCK_HOLD_MS = 500;

/**
 * The composer on screen. Between two threads there is briefly none, and under a sheet it only looks gone: the last one
 * stands in then, so a docked pill doesn't jump to its corner and back.
 */
function useHeldComposer(composer: FloatingObstacle | null) {
  const [held, setHeld] = useState(composer);
  if (composer !== null && composer !== held) setHeld(composer);
  const lost = composer === null && held !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets go of the composer once the navigator has moved on from it
  useEffect(() => {
    if (!lost) return;
    const drop = () => {
      if (!isPresentedRoute(rootNavigationRef.getCurrentOptions())) setHeld(null);
    };
    let timer = setTimeout(drop, DOCK_HOLD_MS);
    const unsubscribe = rootNavigationRef.addListener("state", () => {
      clearTimeout(timer);
      timer = setTimeout(drop, DOCK_HOLD_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [lost]);
  return composer ?? held;
}

/** Without its place, which changes with the keyboard. */
function dockedSize(geometry: FloatingGeometry, dock: FloatingObstacle): FloatingSize {
  const { width, height } = dockFrame(geometry, dock, 0);
  return { width, height };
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
  readonly onCopyFrame: () => void;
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
      onCopyFrame={props.onCopyFrame}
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
 * The player rests at its place plus an offset that springs to nothing; while dragged it hangs from the finger instead,
 * by the part that was grabbed. So a new place, a taller composer or the keyboard only changes where it rests, and
 * everything runs on the UI thread. It grows and shrinks (`box`) with the edges at its corner staying put.
 */
function useFloatingPlacement(props: {
  readonly geometry: FloatingGeometry;
  /** How much of the height is the picture; the deck has the rest. */
  readonly picture: number;
  readonly place: FloatingPlace;
  readonly onPlace: (place: FloatingPlace) => void;
}) {
  const { onPlace } = props;
  const keyboard = useReanimatedKeyboardAnimation();
  const geometry = useSharedValue(props.geometry);
  const place = useSharedValue(props.place);
  const box = useSharedValue({ ...props.geometry.size, picture: props.picture });
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const dragging = useSharedValue(false);
  const finger = useSharedValue<FloatingPoint>(STILL);
  /** Where in the player the finger holds it, as a fraction of its size: a docked pill shrinks under the finger. */
  const grab = useSharedValue<FloatingPoint>(STILL);
  const overDock = useSharedValue(false);
  const rest = useDerivedValue(() =>
    restPosition(geometry.value, place.value, Math.max(0, -keyboard.height.value), box.value),
  );

  const settle = (
    nextGeometry: FloatingGeometry,
    nextPlace: FloatingPlace,
    release: { readonly at: FloatingPoint; readonly velocity: FloatingPoint } | null,
  ) => {
    "worklet";
    const height = Math.max(0, -keyboard.height.value);
    const was = restPosition(geometry.value, place.value, height, box.value);
    const to = restPosition(nextGeometry, nextPlace, height, box.value);
    const resized = windowChanged(geometry.value, nextGeometry);
    geometry.set(nextGeometry);
    place.set(nextPlace);
    if (dragging.value) return;
    if (resized) {
      // A turned or resized window is laid out anew: be in place at once, not flying in from the old one.
      offsetX.set(0);
      offsetY.set(0);
      return;
    }
    // Nothing moved, so a spring still running from a throw keeps its speed.
    if (release === null && Math.hypot(to.x - was.x, to.y - was.y) < 0.5) return;
    const from = release?.at ?? { x: was.x + offsetX.value, y: was.y + offsetY.value };
    const velocity = release?.velocity ?? STILL;
    offsetX.set(from.x - to.x);
    offsetY.set(from.y - to.y);
    offsetX.set(withSpring(0, { ...SPRING, velocity: velocity.x }));
    offsetY.set(withSpring(0, { ...SPRING, velocity: velocity.y }));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a new window size, bar, place or picture shape to the UI thread, which owns the position
  useLayoutEffect(() => {
    runOnUI((next: FloatingGeometry, picture: number, nextPlace: FloatingPlace) => {
      "worklet";
      const to = { ...next.size, picture };
      const resized = windowChanged(geometry.value, next);
      settle(next, nextPlace, null);
      // A pill in the hand has the size it floats at; letting go gives it the one for its place.
      if (!dragging.value || next.dock === null) box.set(resized ? to : withTiming(to, GROW));
    })(props.geometry, props.picture, props.place);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the worklet only reads shared values
  }, [props.geometry, props.picture, props.place]);

  const held = () => {
    "worklet";
    return {
      x: finger.value.x - grab.value.x * box.value.width,
      y: finger.value.y - grab.value.y * box.value.height,
    };
  };

  const drag: PanGestureConfig = {
    minDistance: 8,
    maxPointers: 1,
    onActivate: (event) => {
      "worklet";
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      finger.set({ x: event.absoluteX, y: event.absoluteY });
      grab.set({
        x: (event.absoluteX - rest.value.x - offsetX.value) / box.value.width,
        y: (event.absoluteY - rest.value.y - offsetY.value) / box.value.height,
      });
      dragging.set(true);
      if (geometry.value.dock !== null) box.set(withTiming(PILL_BOX, GROW));
    },
    onUpdate: (event) => {
      "worklet";
      if (!dragging.value) return;
      finger.set({ x: event.absoluteX, y: event.absoluteY });
      overDock.set(
        placeAfterRelease(geometry.value, Math.max(0, -keyboard.height.value), {
          from: place.value,
          moved: { x: event.translationX, y: event.translationY },
          at: held(),
          fingerX: event.absoluteX,
          velocity: STILL,
        }) === "dock",
      );
    },
    onDeactivate: (event) => {
      "worklet";
      const height = Math.max(0, -keyboard.height.value);
      const at = held();
      const velocity = event.canceled ? STILL : { x: event.velocityX, y: event.velocityY };
      const { dock } = geometry.value;
      const next = placeAfterRelease(geometry.value, height, {
        from: place.value,
        moved: { x: event.translationX, y: event.translationY },
        at,
        fingerX: event.absoluteX,
        velocity,
      });
      dragging.set(false);
      overDock.set(false);
      if (dock === null) settle(geometry.value, next, { at, velocity });
      else {
        const { width, height: tall } =
          next === "dock" ? dockFrame(geometry.value, dock, height) : PILL_BOX;
        settle({ ...geometry.value, size: { width, height: tall } }, next, { at, velocity });
        box.set(withTiming({ width, height: tall, picture: tall }, GROW));
      }
      runOnJS(onPlace)(next);
    },
  };
  // A gesture belongs to one view, and the picture and the pill are two.
  const gesture = usePanGesture(drag);
  const pillGesture = usePanGesture(drag);

  const style = useAnimatedStyle(() => ({
    width: box.value.width,
    height: box.value.height,
    transform: dragging.value
      ? [
          { translateX: finger.value.x - grab.value.x * box.value.width },
          { translateY: finger.value.y - grab.value.y * box.value.height },
        ]
      : [
          { translateX: rest.value.x + offsetX.value },
          { translateY: rest.value.y + offsetY.value },
        ],
  }));

  const pictureStyle = useAnimatedStyle(() => ({ height: box.value.picture }));

  const dockOpacity = useDerivedValue(() => withTiming(overDock.value ? 1 : 0, FADE));
  const dockStyle = useAnimatedStyle(() => {
    const { dock } = geometry.value;
    if (dock === null) return { opacity: 0 };
    const frame = dockFrame(geometry.value, dock, Math.max(0, -keyboard.height.value));
    return {
      opacity: dockOpacity.value,
      width: frame.width,
      height: frame.height,
      transform: [{ translateX: frame.x }, { translateY: frame.y }],
    };
  });

  return { gesture, pillGesture, style, pictureStyle, dockStyle };
}
