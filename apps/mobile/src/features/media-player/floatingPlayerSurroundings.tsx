import { useIsFocused } from "@react-navigation/native";
import {
  use,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import { Dimensions, Keyboard, Platform, useWindowDimensions, View } from "react-native";

import { usePaneRole } from "../../components/ui/Pane";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import {
  floatingPlayerFits,
  inlinePlayerOnScreen,
  type FloatingObstacle,
} from "./floatingPlayerGeometry";
import {
  floatingPlayerSurroundings,
  setFloatingObstacle,
  setInlineVideo,
  subscribeFloatingPlayerSurroundings,
} from "./floatingPlayerStore";
import { useNowPlaying } from "./nowPlaying";
import { NOW_PLAYING_CARD_GAP, NOW_PLAYING_CARD_HEIGHT } from "./nowPlayingState";
import { ShuttleVideo } from "./ShuttleVideoView";

const floatsOnThisDevice =
  Platform.OS === "ios" && Platform.isPad === true && ShuttleVideo !== null;

/**
 * Whether the current item is a video floating over the app (FloatingVideoPlayer) instead of showing in the now-playing
 * pill: on iPad, in a window wide enough for it.
 */
export function useVideoFloats() {
  const item = useNowPlaying();
  const window = useWindowDimensions();
  return floatsOnThisDevice && item?.kind === "video" && floatingPlayerFits(window);
}

/**
 * Whether the screen of `threadId` keeps the now-playing bar's place above its composer free, because the floating pill
 * is docked there. A thread on a sheet covers the pill, and has a bar of its own.
 */
export function useFloatingPillSlot(threadId: string | null) {
  const docked = useSyncExternalStore(
    subscribeFloatingPlayerSurroundings,
    () => floatingPlayerSurroundings().docked,
  );
  const covered = usePaneRole() === null;
  return docked && threadId !== null && !covered;
}

/** A screen counts while it is the one shown: workspace tabs stay mounted behind the selected one. */
function useShownScreen() {
  const focused = useIsFocused();
  return focused && use(NativeWorkspaceTabActivityContext)?.active !== false;
}

/** Keeps the floating player's bottom corners above a bar while the bar shows (null: it doesn't). */
export function useFloatingObstacle(obstacle: FloatingObstacle | null) {
  const id = useId();
  const { left, right, height, keyboardOverlap, threadId } = obstacle ?? {};
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the floating player, mounted outside this tree, where the bar is
  useEffect(() => {
    if (
      !floatsOnThisDevice ||
      left === undefined ||
      right === undefined ||
      height === undefined ||
      keyboardOverlap === undefined
    )
      return;
    setFloatingObstacle(id, { left, right, height, keyboardOverlap, threadId });
  }, [id, left, right, height, keyboardOverlap, threadId]);
  const gone = obstacle === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forgets the bar once it hides or unmounts
  useEffect(() => {
    if (gone) return;
    return () => setFloatingObstacle(id, null);
  }, [id, gone]);
}

const INLINE_CHECK_MS = 250;

/**
 * Around an inline video: while its own picture shows on screen the floating player hides, so the video isn't shown
 * twice. Its place in the window is measured, because scrolling, the keyboard and the columns all move it without
 * telling React; that runs only while this video is the current item and its screen is shown.
 */
export function InlineVideoPresence(props: {
  readonly playerKey: string;
  readonly fill: boolean;
  readonly children: ReactNode;
}) {
  const id = useId();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const floats = useVideoFloats();
  const current = useNowPlaying()?.key === props.playerKey;
  const shown = useShownScreen();
  const watching = floats && current && shown;
  const { playerKey } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the native view's place in the window, which changes without a render
  useEffect(() => {
    if (!watching) return;
    let live = true;
    const check = () =>
      ref.current?.measureInWindow((x, y, width, height) => {
        if (!live) return;
        const onScreen = inlinePlayerOnScreen(
          { x, y, width, height },
          Dimensions.get("window"),
          floatingPlayerSurroundings().obstacles,
          Keyboard.metrics()?.height ?? 0,
        );
        setInlineVideo(id, onScreen ? playerKey : null);
      });
    check();
    const timer = setInterval(check, INLINE_CHECK_MS);
    return () => {
      live = false;
      clearInterval(timer);
      setInlineVideo(id, null);
    };
  }, [id, watching, playerKey]);
  return (
    <View
      ref={ref}
      collapsable={false}
      style={props.fill ? { flex: 1, alignSelf: "stretch" } : { width: "100%" }}
    >
      {props.children}
    </View>
  );
}

const COMPOSER_SETTLE_MS = 80;

/**
 * Fills a thread's composer (panels and status pill included) to tell the floating player how high it stands. Its
 * height is read from layout rather than its place in the window, which moves with the keyboard.
 */
export function ComposerFloatingObstacle(props: {
  /** Null while it composes a new task. */
  readonly threadId: string | null;
  readonly maxWidth: number | undefined;
  /** The gap under the composer, and how far it sinks into that edge's inset when the keyboard carries it. */
  readonly bottom: number;
  readonly keyboardOverlap: number;
}) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [frame, setFrame] = useState<{ x: number; width: number; height: number } | null>(null);
  const shown = useShownScreen();
  const slot = useFloatingPillSlot(props.threadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a pending measurement on unmount
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const width = Math.min(frame?.width ?? 0, props.maxWidth ?? Infinity);
  const left = frame === null ? 0 : frame.x + (frame.width - width) / 2;
  useFloatingObstacle(
    frame !== null && shown
      ? {
          left,
          right: left + width,
          height: frame.height + props.bottom,
          keyboardOverlap: props.keyboardOverlap,
          threadId: props.threadId ?? undefined,
        }
      : null,
  );
  if (!floatsOnThisDevice) return null;
  return (
    <View
      ref={ref}
      collapsable={false}
      pointerEvents="none"
      className="absolute inset-0"
      // The docked pill rests on the composer, not on the place kept for it.
      style={slot ? { top: NOW_PLAYING_CARD_HEIGHT + NOW_PLAYING_CARD_GAP } : undefined}
      onLayout={() => {
        // The composer animates its height frame by frame; the picture moves once, to where it ends.
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          ref.current?.measureInWindow((x, _y, width, height) => setFrame({ x, width, height }));
        }, COMPOSER_SETTLE_MS);
      }}
    />
  );
}
