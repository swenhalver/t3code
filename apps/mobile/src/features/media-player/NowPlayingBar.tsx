import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { usePaneRole } from "../../components/ui/Pane";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useVideoFloats } from "./floatingPlayerSurroundings";
import { NowPlayingFullscreen } from "./NowPlayingFullscreen";
import {
  closeNowPlaying,
  openNowPlayingThread,
  toggleNowPlaying,
  useNowPlaying,
  useNowPlayingProgress,
  type NowPlayingItem,
} from "./nowPlaying";
import { nowPlayingTitleAction } from "./nowPlayingState";
import { SkipIcon, shuttleClock } from "./ShuttleDeck";
import { command } from "./shuttleEngine";
import { useShuttleSkip } from "./shuttleSettings";
import { ShuttleVideo } from "./ShuttleVideoView";

/** The card's height, and the gap it keeps above the tab bar or composer. */
export const NOW_PLAYING_CARD_HEIGHT = 70;
export const NOW_PLAYING_CARD_GAP = 8;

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

/**
 * The player's current item, playing or paused, as a pill floating above the tab bar or composer, on every screen
 * (its source's thread included). `threadId` is the screen's thread (null: none), where the title scrolls to the
 * source instead of opening its thread. The caller places it with `style`. On iPad a video floats over the app instead
 * (FloatingVideoPlayer), except on a sheet or full-screen page, which covers it: those have no pane role.
 */
export function NowPlayingBar(props: {
  readonly threadId: string | null;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const item = useNowPlaying();
  const floats = useVideoFloats();
  const covered = usePaneRole() === null;
  if (item === null || (floats && !covered)) return null;
  return <NowPlayingCard item={item} hereThreadId={props.threadId} style={props.style} />;
}

/**
 * The bar at the foot of a screen with no tab bar or composer to float over (files, attachments), in the column's
 * flow so it covers nothing. Its title opens the source's thread, as from any other screen.
 */
export function NowPlayingFooter() {
  const insets = useSafeAreaInsets();
  return (
    <NowPlayingBar
      threadId={null}
      style={{
        width: "100%",
        maxWidth: 560,
        alignSelf: "center",
        paddingHorizontal: 12,
        paddingTop: NOW_PLAYING_CARD_GAP,
        paddingBottom: Math.max(insets.bottom, NOW_PLAYING_CARD_GAP),
      }}
    />
  );
}

export function NowPlayingCard(props: {
  readonly item: NowPlayingItem;
  readonly hereThreadId: string | null;
  readonly style?: StyleProp<ViewStyle>;
  /** The floating player's pill: its picture turns it back into the mini player, and VoiceOver can move it. */
  readonly floating?: {
    readonly onRestore: () => void;
    readonly onFullscreen: () => void;
    readonly actions: ReadonlyArray<{ readonly name: string; readonly label: string }>;
    readonly onAction: (name: string) => void;
  };
}) {
  const { item, floating } = props;
  const gt = useGT();
  const progress = useNowPlayingProgress();
  const skip = useShuttleSkip();
  const [fullscreen, setFullscreen] = useState(false);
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
          accessibilityActions={floating?.actions}
          onAccessibilityAction={({ nativeEvent }) => floating?.onAction(nativeEvent.actionName)}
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
