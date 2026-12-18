import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import { useGT } from "gt-react-native";
import { HeaderHeightContext } from "@react-navigation/elements";
import { use, useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { usePaneRole } from "../../components/ui/Pane";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useControlTheme } from "../../components/ui/useControlTheme";
import {
  NativeColumnLayoutMetricsContext,
  useNativeColumnLayoutMetrics,
} from "../../native/native-layout-metrics";
import { PLACE_SPRING, THROW_SECONDS } from "./floatingPlayerGeometry";
import { useFloatingPillSlot, useVideoFloats } from "./floatingPlayerSurroundings";
import { NowPlayingFullscreen } from "./NowPlayingFullscreen";
import {
  closeNowPlaying,
  openNowPlayingThread,
  toggleNowPlaying,
  useNowPlaying,
  useNowPlayingProgress,
  type NowPlayingItem,
} from "./nowPlaying";
import {
  NOW_PLAYING_CARD_GAP,
  NOW_PLAYING_CARD_HEIGHT,
  NOW_PLAYING_TOP_SPACE,
  nowPlayingTitleAction,
} from "./nowPlayingState";
import {
  holdNowPlayingPlace,
  landNowPlaying,
  moveNowPlaying,
  nowPlayingMoves,
  sendNowPlaying,
  useNowPlayingPlace,
  type NowPlayingPlace,
} from "./nowPlayingPlace";
import { SkipIcon, shuttleClock } from "./ShuttleDeck";
import { command } from "./shuttleEngine";
import { useShuttleSkip } from "./shuttleSettings";
import { ShuttleVideo } from "./ShuttleVideoView";

const ART_SIZE = 50;
const StyledGlassView = withUniwind(GlassView, { style: { fromClassName: "className" } });

/**
 * Whether the workspace's root screen shows the card: whenever the native player holds an item, as on the Mac, unless
 * it is a video floating over the app instead (FloatingVideoPlayer).
 */
export function useNowPlayingBarShown() {
  const floats = useVideoFloats();
  return useNowPlaying() !== null && !floats;
}

/** The room a screen with the bar keeps free under its title bar: none unless the iPhone's pill was moved there. */
export function useNowPlayingTopSpace() {
  const shown = useNowPlayingBarShown();
  const { target } = useNowPlayingPlace();
  return shown && target === "top" ? NOW_PLAYING_TOP_SPACE : 0;
}

/**
 * The player's current item as a pill, on every screen. `threadId` is the screen's (null: none), where the title scrolls
 * to the source. On iPad a video floats over the app (FloatingVideoPlayer) except on a sheet or full-screen page, which
 * has no pane role; docked, it gets this place empty.
 */
export function NowPlayingBar(props: {
  readonly threadId: string | null;
  /** A screen has one at each place; only the one the pill is at shows. */
  readonly place: NowPlayingPlace;
  /** A worklet: how far below the place at the top the one at the bottom is, on this screen. */
  readonly travel: () => number;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const item = useNowPlaying();
  const floats = useVideoFloats();
  const covered = usePaneRole() === null;
  const slot = useFloatingPillSlot(props.threadId);
  const { at } = useNowPlayingPlace();
  if (at !== props.place) return null;
  if (slot) return <View style={[{ height: NOW_PLAYING_CARD_HEIGHT }, props.style]} />;
  if (item === null || (floats && !covered)) return null;
  if (!nowPlayingMoves)
    return <NowPlayingCard item={item} hereThreadId={props.threadId} style={props.style} />;
  return <MovableCard item={item} {...props} />;
}

/** The iPhone's pill: dragged or flicked between the two places. Sideways drags are left to the back swipe. */
function MovableCard(props: {
  readonly item: NowPlayingItem;
  readonly threadId: string | null;
  readonly place: NowPlayingPlace;
  readonly travel: () => number;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const { place, travel } = props;
  const gt = useGT();
  const { canMove } = useNowPlayingPlace();
  const other = place === "top" ? "bottom" : "top";
  const offset = useSharedValue(0);
  const grabbed = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a screen closed while its pill was on the way leaves it at the place it was let go for
  useEffect(() => landNowPlaying, []);
  const gesture = usePanGesture({
    enabled: canMove,
    maxPointers: 1,
    activeOffsetY: [-10, 10],
    failOffsetX: [-16, 16],
    onActivate: (event) => {
      "worklet";
      cancelAnimation(offset);
      grabbed.set(offset.value - event.translationY);
    },
    onUpdate: (event) => {
      "worklet";
      const far = place === "top" ? travel() : -travel();
      const to = grabbed.value + event.translationY;
      offset.set(Math.min(Math.max(to, Math.min(0, far)), Math.max(0, far)));
    },
    onDeactivate: (event) => {
      "worklet";
      const far = place === "top" ? travel() : -travel();
      const velocity = event.canceled ? 0 : event.velocityY;
      const leaves = (offset.value + velocity * THROW_SECONDS) / far > 0.5;
      runOnJS(sendNowPlaying)(leaves ? other : place);
      offset.set(
        withSpring(
          leaves ? far : 0,
          { ...PLACE_SPRING, velocity, reduceMotion: ReduceMotion.System },
          (arrived) => {
            "worklet";
            if (arrived === true && leaves) runOnJS(landNowPlaying)();
          },
        ),
      );
    },
  });
  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View pointerEvents="box-none" collapsable={false} style={[props.style, moved]}>
        <NowPlayingCard
          item={props.item}
          hereThreadId={props.threadId}
          moves={
            canMove
              ? {
                  actions: [
                    {
                      name: other,
                      label: place === "top" ? gt`Move to the bottom` : gt`Move to the top`,
                    },
                  ],
                  onAction: () => moveNowPlaying(other),
                }
              : undefined
          }
        />
      </Animated.View>
    </GestureDetector>
  );
}

/**
 * A screen with no tab bar or composer to float over (files, attachments): the bar sits in the column's flow, at its
 * foot or under its title bar, so it covers nothing. Its title opens the source's thread, as from any other screen.
 */
export function NowPlayingColumn(props: { readonly children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const metrics = useNativeColumnLayoutMetrics();
  const headerHeight = use(HeaderHeightContext);
  const barInset = useContentTopInset();
  const shown = useNowPlayingBarShown();
  const { at } = useNowPlayingPlace();
  const [height, setHeight] = useState(0);
  const under = shown && at === "top";
  const foot = Math.max(insets.bottom, NOW_PLAYING_CARD_GAP);
  const travel = () => {
    "worklet";
    return height - foot - NOW_PLAYING_CARD_HEIGHT - barInset - NOW_PLAYING_CARD_GAP;
  };
  const bar = { width: "100%", maxWidth: 560, alignSelf: "center", paddingHorizontal: 12 } as const;
  return (
    <View
      className="flex-1"
      onLayout={nowPlayingMoves ? (event) => setHeight(event.nativeEvent.layout.height) : undefined}
    >
      {/* Over the page below it, which it crosses on its way down. */}
      <View pointerEvents="box-none" className="z-10">
        <NowPlayingBar
          threadId={null}
          place="top"
          travel={travel}
          style={{
            ...bar,
            paddingTop: barInset + NOW_PLAYING_CARD_GAP,
            paddingBottom: NOW_PLAYING_CARD_GAP,
          }}
        />
      </View>
      {/* Under the bar the page no longer reaches the title bar, so it has nothing of it to clear. */}
      <HeaderHeightContext value={under ? 0 : headerHeight}>
        <NativeColumnLayoutMetricsContext
          value={
            under && metrics !== null
              ? { ...metrics, safeArea: { ...metrics.safeArea, top: 0 } }
              : metrics
          }
        >
          <SafeAreaInsetsContext value={under ? { ...insets, top: 0 } : insets}>
            <View className="flex-1">{props.children}</View>
          </SafeAreaInsetsContext>
        </NativeColumnLayoutMetricsContext>
      </HeaderHeightContext>
      <NowPlayingBar
        threadId={null}
        place="bottom"
        travel={travel}
        style={{ ...bar, paddingTop: NOW_PLAYING_CARD_GAP, paddingBottom: foot }}
      />
    </View>
  );
}

export function NowPlayingCard(props: {
  readonly item: NowPlayingItem;
  readonly hereThreadId: string | null;
  readonly style?: StyleProp<ViewStyle>;
  /** The floating player's pill: its picture turns it back into the mini player. */
  readonly floating?: { readonly onRestore: () => void; readonly onFullscreen: () => void };
  /** The other places VoiceOver can move it to. */
  readonly moves?: {
    readonly actions: ReadonlyArray<{ readonly name: string; readonly label: string }>;
    readonly onAction: (name: string) => void;
  };
}) {
  const { item, floating, moves } = props;
  const gt = useGT();
  const progress = useNowPlayingProgress();
  const skip = useShuttleSkip();
  const [fullscreen, setFullscreen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the pill where it is, outside this tree, for as long as the viewer it holds is open
  useEffect(() => (fullscreen ? holdNowPlayingPlace() : undefined), [fullscreen]);
  const fraction = progress.d ? Math.min(1, Math.max(0, progress.t / progress.d)) : 0;
  const video = item.kind === "video";
  const here = item.threadId === props.hereThreadId;
  const openFullscreen = floating?.onFullscreen ?? (() => setFullscreen(true));
  const openSource = () => {
    if (nowPlayingTitleAction(item, props.hereThreadId) === "fullscreen") openFullscreen();
    else openNowPlayingThread(props.hereThreadId);
  };
  const subtitle = item.threadTitle
    ? `${shuttleClock(progress.t)} · ${item.threadTitle}`
    : shuttleClock(progress.t);
  return (
    <View pointerEvents="box-none" style={props.style}>
      <CardSurface>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            floating
              ? gt`Show ${{ title: item.title }} in the mini player`
              : gt`Open ${{ title: item.title }} full screen`
          }
          accessibilityActions={moves?.actions}
          onAccessibilityAction={({ nativeEvent }) => moves?.onAction(nativeEvent.actionName)}
          onPress={floating?.onRestore ?? openFullscreen}
          className="items-center justify-center overflow-hidden rounded-full bg-subtle active:opacity-80"
          style={{ width: ART_SIZE, height: ART_SIZE }}
        >
          {video && ShuttleVideo !== null ? (
            <ShuttleVideo
              playerKey={item.key}
              source=""
              posterTime={0}
              inverted={false}
              fill
              style={{ width: ART_SIZE, height: ART_SIZE }}
            />
          ) : (
            <SymbolView
              name="waveform"
              size={24}
              tintColorClassName="accent-primary"
              type="monochrome"
            />
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ title: item.title }}`}
          accessibilityHint={
            item.threadId === null
              ? undefined
              : here
                ? gt`Scrolls to it in this thread`
                : gt`Opens the thread it is playing from`
          }
          onPress={openSource}
          className="min-w-0 flex-1 justify-center gap-[3px] self-stretch active:opacity-70"
        >
          <Text className="font-t3-semibold text-[14px] text-foreground" numberOfLines={1}>
            {item.title}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-secondary" numberOfLines={1}>
            {subtitle}
          </Text>
          <View className="mt-[3px] h-[3px] overflow-hidden rounded-full bg-foreground/20">
            <View
              className="h-full rounded-full bg-primary"
              style={{ width: `${fraction * 100}%` }}
            />
          </View>
        </Pressable>
        <CardButton
          label={gt`Back ${{ seconds: skip }} seconds`}
          width={32}
          onPress={() => command(item.key, "skip", -skip)}
        >
          <SkipIcon direction={-1} seconds={skip} size={24} ink="foreground" />
        </CardButton>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={progress.playing ? gt`Pause` : gt`Play`}
          onPress={toggleNowPlaying}
          hitSlop={2}
          className="mx-0.5 size-10 items-center justify-center rounded-full bg-foreground active:opacity-70"
        >
          <SymbolView
            name={progress.playing ? "pause.fill" : "play.fill"}
            size={16}
            tintColorClassName="accent-screen"
            type="monochrome"
          />
        </Pressable>
        <CardButton
          label={gt`Forward ${{ seconds: skip }} seconds`}
          width={32}
          onPress={() => command(item.key, "skip", skip)}
        >
          <SkipIcon direction={1} seconds={skip} size={24} ink="foreground" />
        </CardButton>
        <CardButton
          label={gt`Close player`}
          width={26}
          // Its slop reaches into the card's right padding rather than over the skip button.
          slop={{ left: 4, right: 14 }}
          onPress={() => closeNowPlaying(item.key)}
        >
          <SymbolView
            name="xmark"
            size={12}
            weight="semibold"
            tintColorClassName="accent-foreground-secondary"
            type="monochrome"
          />
        </CardButton>
      </CardSurface>
      {fullscreen ? <NowPlayingFullscreen item={item} onExit={() => setFullscreen(false)} /> : null}
    </View>
  );
}

/** The tab bar's own liquid glass where iOS has it, so the two read as one family; a plain card before that. */
function CardSurface(props: { readonly children: ReactNode }) {
  const { colorScheme } = useControlTheme();
  const layout = "flex-row items-center gap-[9px] rounded-full pr-[14px] pl-[11px]";
  if (Platform.OS === "ios" && isGlassEffectAPIAvailable()) {
    return (
      <StyledGlassView
        glassEffectStyle="regular"
        colorScheme={colorScheme}
        className={layout}
        style={{ height: NOW_PLAYING_CARD_HEIGHT }}
      >
        {props.children}
      </StyledGlassView>
    );
  }
  return (
    <View
      className={`${layout} border-[0.5px] border-border-subtle bg-card`}
      style={{
        height: NOW_PLAYING_CARD_HEIGHT,
        boxShadow: "0 8px 24px rgba(0,0,0,0.25)",
      }}
    >
      {props.children}
    </View>
  );
}

/** A glyph button whose visible box is narrower than 44 pt; hitSlop keeps the target 44 wide. */
function CardButton(props: {
  readonly label: string;
  readonly width: number;
  readonly slop?: { readonly left: number; readonly right: number };
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const even = Math.max(0, (44 - props.width) / 2);
  const slop = props.slop ?? { left: even, right: even };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={slop}
      className="h-11 items-center justify-center active:opacity-60"
      style={{ width: props.width }}
    >
      {props.children}
    </Pressable>
  );
}
