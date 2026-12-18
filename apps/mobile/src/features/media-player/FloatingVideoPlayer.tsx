import { NavigationContainerRefContext } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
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
import { NowPlayingFullscreen } from "./NowPlayingFullscreen";
import {
  closeNowPlaying,
  toggleNowPlaying,
  useNowPlaying,
  useNowPlayingAspect,
  useNowPlayingIsBuffering,
  useNowPlayingIsPlaying,
  type NowPlayingItem,
} from "./nowPlaying";
import { ShuttleVideo } from "./ShuttleVideoView";

const SPRING = { stiffness: 260, damping: 27, mass: 1, reduceMotion: ReduceMotion.System } as const;
const FADE = { duration: 160, reduceMotion: ReduceMotion.System } as const;
// The inline player it left, or the one just opened, has said by now whether it shows.
const APPEAR_DELAY_MS = 200;
// Closing full screen detaches its video layer, and iOS leaves the remaining ones black until it reconnects the player.
const AFTER_FULLSCREEN_DELAY_MS = 650;
const STILL = { x: 0, y: 0 };

/**
 * The current video floating over the app on iPad, as in YouTube: a live picture with play/pause and close that is
 * dragged between the window's corners. Mounted once above every screen, so moving about the app neither restarts it
 * nor moves it; full screen and sheets cover it. Audio, iPhone and narrow windows keep the now-playing pill.
 */
export function FloatingVideoPlayer() {
  const item = useNowPlaying();
  const floats = useVideoFloats();
  // Kept here, where nothing unmounts it: the next video opens in the corner the last one was left in.
  const [corner, setCorner] = useState<FloatingCorner>("bottomRight");
  const [fullscreen, setFullscreen] = useState<NowPlayingItem | null>(null);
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
          covered={fullscreen !== null}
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
  /** Full screen is up, or still closing. */
  readonly covered: boolean;
  readonly onCorner: (corner: FloatingCorner) => void;
  readonly onOpen: () => void;
}) {
  const { item, window, corner, onCorner } = props;
  const gt = useGT();
  const playing = useNowPlayingIsPlaying();
  const buffering = useNowPlayingIsBuffering();
  const aspect = useNowPlayingAspect();
  const insets = useSafeAreaInsets();
  const surroundings = useSyncExternalStore(
    subscribeFloatingPlayerSurroundings,
    floatingPlayerSurroundings,
  );
  const { covered } = props;
  const shown = !covered && !surroundings.inline.includes(item.key);
  const placement = useFloatingPlacement({
    geometry: {
      window,
      insets,
      size: floatingPlayerSize(aspect),
      obstacles: surroundings.obstacles,
    },
    corner,
    onCorner,
  });
  const opacity = useSharedValue(0);
  const wasCovered = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades the picture on the UI thread as the inline player leaves or returns
  useLayoutEffect(() => {
    const delay = wasCovered.current ? AFTER_FULLSCREEN_DELAY_MS : APPEAR_DELAY_MS;
    wasCovered.current = covered;
    opacity.set(shown ? withDelay(delay, withTiming(1, FADE)) : withTiming(0, FADE));
  }, [covered, opacity, shown]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const cornerLabels: Record<FloatingCorner, string> = {
    topLeft: gt`Move to the top left`,
    topRight: gt`Move to the top right`,
    bottomLeft: gt`Move to the bottom left`,
    bottomRight: gt`Move to the bottom right`,
  };
  if (ShuttleVideo === null) return null;
  return (
    <GestureDetector gesture={placement.gesture}>
      <Animated.View
        collapsable={false}
        pointerEvents={shown ? "auto" : "none"}
        accessibilityElementsHidden={!shown}
        className="absolute top-0 left-0 rounded-[6px] bg-black"
        style={[{ boxShadow: "0 4px 18px rgba(0,0,0,0.35)" }, placement.style, fade]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ title: item.title }} full screen`}
          accessibilityActions={FLOATING_CORNERS.filter((name) => name !== corner).map((name) => ({
            name,
            label: cornerLabels[name],
          }))}
          onAccessibilityAction={({ nativeEvent }) => {
            const next = FLOATING_CORNERS.find((name) => name === nativeEvent.actionName);
            if (next !== undefined) placement.moveTo(next);
          }}
          onPress={props.onOpen}
          className="flex-1 overflow-hidden rounded-[6px]"
        >
          <ShuttleVideo
            playerKey={item.key}
            source=""
            posterTime={0}
            inverted={false}
            style={{ flex: 1 }}
          />
        </Pressable>
        <PictureButton
          side="left"
          label={playing ? gt`Pause` : gt`Play`}
          onPress={toggleNowPlaying}
        >
          {buffering ? (
            <ActivityIndicator color="#ffffff" />
          ) : (
            <SymbolView
              name={playing ? "pause.fill" : "play.fill"}
              size={17}
              tintColor="#ffffff"
              type="monochrome"
            />
          )}
        </PictureButton>
        <PictureButton
          side="right"
          label={gt`Close player`}
          onPress={() => closeNowPlaying(item.key)}
        >
          <SymbolView
            name="xmark"
            size={15}
            weight="semibold"
            tintColor="#ffffff"
            type="monochrome"
          />
        </PictureButton>
      </Animated.View>
    </GestureDetector>
  );
}

/** A 36 pt dark disc in one of the picture's top corners, with a 44 pt target. */
function PictureButton(props: {
  readonly side: "left" | "right";
  readonly label: string;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className="absolute top-[2px] size-[44px] items-center justify-center active:opacity-70"
      style={props.side === "left" ? { left: 1 } : { right: 1 }}
    >
      <View
        className="size-[36px] items-center justify-center rounded-full"
        style={{ backgroundColor: "rgba(40,40,40,0.82)" }}
      >
        {props.children}
      </View>
    </Pressable>
  );
}

/**
 * The picture rests at its corner plus an offset: the finger's while dragged, otherwise springing to nothing. So a new
 * corner, a taller composer or the keyboard only changes where it rests, and everything runs on the UI thread.
 */
function useFloatingPlacement(props: {
  readonly geometry: FloatingGeometry;
  readonly corner: FloatingCorner;
  readonly onCorner: (corner: FloatingCorner) => void;
}) {
  const { onCorner } = props;
  const keyboard = useReanimatedKeyboardAnimation();
  const geometry = useSharedValue(props.geometry);
  const corner = useSharedValue(props.corner);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const dragging = useSharedValue(false);
  const grabbedAt = useSharedValue<FloatingPoint>(STILL);
  const rest = useDerivedValue(() =>
    cornerPosition(geometry.value, corner.value, Math.max(0, -keyboard.height.value)),
  );

  const settle = (
    nextGeometry: FloatingGeometry,
    nextCorner: FloatingCorner,
    velocity: FloatingPoint,
  ) => {
    "worklet";
    const height = Math.max(0, -keyboard.height.value);
    const from = cornerPosition(geometry.value, corner.value, height);
    const to = cornerPosition(nextGeometry, nextCorner, height);
    const resized =
      geometry.value.window.width !== nextGeometry.window.width ||
      geometry.value.window.height !== nextGeometry.window.height;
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
    runOnUI((next: FloatingGeometry) => {
      "worklet";
      settle(next, corner.value, STILL);
    })(props.geometry);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the worklet only reads shared values
  }, [props.geometry]);

  const gesture = usePanGesture({
    minDistance: 8,
    maxPointers: 1,
    onActivate: (event) => {
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      dragging.set(true);
      grabbedAt.set({
        x: rest.value.x + offsetX.value - event.translationX,
        y: rest.value.y + offsetY.value - event.translationY,
      });
    },
    onUpdate: (event) => {
      if (!dragging.value) return;
      offsetX.set(grabbedAt.value.x + event.translationX - rest.value.x);
      offsetY.set(grabbedAt.value.y + event.translationY - rest.value.y);
    },
    onDeactivate: (event) => {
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
  });

  const style = useAnimatedStyle(() => ({
    width: geometry.value.size.width,
    height: geometry.value.size.height,
    transform: [
      { translateX: rest.value.x + offsetX.value },
      { translateY: rest.value.y + offsetY.value },
    ],
  }));

  return {
    gesture,
    style,
    moveTo: (next: FloatingCorner) => {
      onCorner(next);
      runOnUI(() => {
        "worklet";
        settle(geometry.value, next, STILL);
      })();
    },
  };
}
