import { useGT } from "gt-react-native";
import { useEffectEvent, useRef, useState } from "react";
import {
  ActivityIndicator,
  PanResponder,
  Pressable,
  Switch,
  TextInput,
  View,
  type LayoutChangeEvent,
} from "react-native";

import { SymbolView, type AppSymbolName, type SFSymbol } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { BackGestureBlocker } from "../../native/BackGestureBlocker";
import type { FloatingControlsFit } from "./floatingPlayerGeometry";
import { normalizeShuttleSkip } from "./shuttleSettings";

/** The Shuttle player's speeds, as on the desktop. */
const PRESETS = [0.5, 1, 1.5, 2, 2.5, 3] as const;
/** Narrower decks swap the pill row for one speed button and its menu. */
const PILLS_MIN_WIDTH = 430;
/** SF Symbols has gobackward.N / goforward.N for these lengths only; others get the plain arrow and the number. */
const SKIP_SYMBOLS = new Set([5, 10, 15, 30, 45, 60, 75, 90]);

export function shuttleClock(seconds: number) {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${secs}` : `${minutes}:${secs}`;
}

export function formatSpeed(rate: number) {
  return `${rate === 0.5 ? ".5" : String(rate)}×`;
}

/** The deck's theme classes: the app's card and accent, or white on a shade when it floats over the picture. */
export interface ShuttleTone {
  readonly text: string;
  readonly muted: string;
  readonly tint: string;
  readonly accentTint: string;
  readonly accentBg: string;
  readonly onAccent: string;
  readonly track: string;
  readonly panel: string;
  readonly border: string;
}

const THEMED: ShuttleTone = {
  text: "text-foreground",
  muted: "text-foreground-muted",
  tint: "accent-foreground",
  accentTint: "accent-primary",
  accentBg: "bg-primary",
  onAccent: "text-primary-foreground",
  track: "bg-border",
  panel: "bg-card",
  border: "border-border",
};

export const FLOATING: ShuttleTone = {
  text: "text-white",
  muted: "text-white/75",
  tint: "accent-white",
  accentTint: "accent-white",
  accentBg: "bg-white",
  onAccent: "text-black",
  track: "bg-white/35",
  panel: "bg-black/75",
  border: "border-white/30",
};

/**
 * Floating over the picture, the seek line sits right above the buttons. So that neither takes the other's taps, the
 * line's touch area reaches only up from there and the buttons' only down, by this much.
 */
export const FLOATING_DECK_REACH = 12;
const FLOATING_SLOP = { top: 0, bottom: FLOATING_DECK_REACH, left: 4, right: 4 };

/** Any SF Symbol (the Shuttle player runs on iOS only; Android never shows it). */
const symbol = (name: string): AppSymbolName => ({ ios: name as SFSymbol, android: "bolt" });

function DeckButton(props: {
  readonly label: string;
  readonly icon: string;
  readonly tone: ShuttleTone;
  readonly size?: number;
  readonly floating?: boolean;
  readonly onPress: () => void;
  readonly active?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={props.active === undefined ? undefined : { expanded: props.active }}
      hitSlop={props.floating ? FLOATING_SLOP : 4}
      onPress={props.onPress}
      className={`${props.floating ? "h-8" : "h-10"} w-9 items-center justify-center rounded-md active:opacity-60`}
    >
      <SymbolView
        name={symbol(props.icon)}
        size={props.size ?? 18}
        tintColorClassName={props.active ? props.tone.accentTint : props.tone.tint}
        type="monochrome"
      />
    </Pressable>
  );
}

/** The seek line. It takes every touch in its frame, so a drag along it only ever seeks. */
export function SeekBar(props: {
  readonly t: number;
  readonly d: number;
  readonly tone: ShuttleTone;
  /** Classes for the touch area: its height, and where the line sits in it. */
  readonly frame: string;
  readonly onSeek: (t: number) => void;
  readonly onScrub: (t: number | null) => void;
}) {
  const gt = useGT();
  const width = useRef(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const move = useEffectEvent((x: number | null, done: boolean) => {
    const t =
      x !== null && width.current > 0 && props.d > 0
        ? Math.min(1, Math.max(0, x / width.current)) * props.d
        : null;
    setScrub(done ? null : t);
    props.onScrub(done ? null : t);
    if (done && t !== null) props.onSeek(t);
  });
  const [responder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => move(event.nativeEvent.locationX, false),
      onPanResponderMove: (event) => move(event.nativeEvent.locationX, false),
      onPanResponderRelease: (event) => move(event.nativeEvent.locationX, true),
      onPanResponderTerminate: () => move(null, true),
    }),
  );
  const shown = scrub ?? props.t;
  const fraction = props.d > 0 ? Math.min(1, Math.max(0, shown / props.d)) : 0;
  return (
    <BackGestureBlocker>
      <View
        accessibilityRole="adjustable"
        accessibilityLabel={gt`Seek`}
        accessibilityValue={{ text: `${shuttleClock(shown)} / ${shuttleClock(props.d)}` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) =>
          props.onSeek(props.t + (event.nativeEvent.actionName === "increment" ? 10 : -10))
        }
        onLayout={(event: LayoutChangeEvent) => {
          width.current = event.nativeEvent.layout.width;
        }}
        className={props.frame}
        {...responder.panHandlers}
      >
        <View pointerEvents="none" className={`h-1 rounded-full ${props.tone.track}`}>
          <View
            className={`h-full rounded-full ${props.tone.accentBg}`}
            style={{ width: `${fraction * 100}%` }}
          />
          <View
            className={`absolute h-3.5 w-3.5 rounded-full ${props.tone.accentBg}`}
            style={{ top: -5, left: `${fraction * 100}%`, marginLeft: -7 }}
          />
        </View>
      </View>
    </BackGestureBlocker>
  );
}

/** What is open over the deck: the speed menu or the settings. */
export type ShuttlePanel = "speed" | "settings";

export interface ShuttleDeckProps {
  readonly kind: "video" | "audio";
  readonly t: number;
  readonly d: number;
  readonly playing: boolean;
  readonly rate: number;
  readonly muted: boolean;
  readonly loop: boolean;
  readonly dark: boolean;
  readonly skip: number;
  /** Full screen in landscape: the deck floats over the picture in white on a shade. */
  readonly floating: boolean;
  readonly fullscreen: boolean;
  readonly rotatable: boolean;
  readonly onPlayPause: () => void;
  readonly onSeek: (t: number) => void;
  readonly onScrub: (t: number | null) => void;
  readonly onMute: () => void;
  readonly onRate: (rate: number) => void;
  readonly onLoop: (on: boolean) => void;
  readonly onDark: (on: boolean) => void;
  readonly onSkip: (seconds: number) => void;
  readonly onFullscreen?: () => void;
  readonly onRotate: () => void;
  readonly panel: ShuttlePanel | null;
  readonly onPanel: (panel: ShuttlePanel | null) => void;
}

/** The Shuttle player's deck: the seek bar, then play, mute, time, speed, settings and full screen. */
export function ShuttleDeck(props: ShuttleDeckProps) {
  const gt = useGT();
  const tone = props.floating ? FLOATING : THEMED;
  const [width, setWidth] = useState(0);
  const { panel } = props;
  const [scrub, setScrub] = useState<number | null>(null);
  const [skipText, setSkipText] = useState<string | null>(null);
  const pills = width >= PILLS_MIN_WIDTH;
  const toggle = (next: ShuttlePanel) => props.onPanel(panel === next ? null : next);
  const commitSkip = () => {
    if (skipText === null) return;
    const value = normalizeShuttleSkip(Number(skipText));
    if (value !== null) props.onSkip(value);
    setSkipText(null);
  };
  const pill = (rate: number) => {
    const on = Math.abs(rate - props.rate) < 1e-6;
    return (
      <Pressable
        key={rate}
        accessibilityRole="button"
        accessibilityLabel={gt`${{ speed: formatSpeed(rate) }} speed`}
        accessibilityState={{ selected: on }}
        hitSlop={props.floating ? { top: 0, bottom: FLOATING_DECK_REACH } : undefined}
        onPress={() => {
          props.onRate(rate);
          if (panel === "speed") toggle("speed");
        }}
        className={`h-8 min-w-9 items-center justify-center rounded-md px-1.5 ${on ? tone.accentBg : ""}`}
      >
        <Text className={`font-t3-medium text-[13px] ${on ? tone.onAccent : tone.text}`}>
          {formatSpeed(rate)}
        </Text>
      </Pressable>
    );
  };
  const speedOn = props.rate !== 1 || panel === "speed";
  const card = `mx-1 mt-2 mb-1 rounded-xl border ${tone.border} ${tone.panel}`;
  return (
    <View
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
      className={`px-2 ${props.floating ? "" : `pb-1 ${tone.panel}`}`}
    >
      {panel === "settings" ? (
        // Claims its own touches: a tap between the settings must not count as a tap on the picture behind.
        <View className={`${card} gap-2 p-3`} onStartShouldSetResponder={() => true}>
          <View className="flex-row items-center gap-2">
            <Text className={`flex-1 text-sm ${tone.text}`}>{gt`Skip`}</Text>
            <TextInput
              accessibilityLabel={gt`Skip length in seconds`}
              value={skipText ?? String(props.skip)}
              onChangeText={(text) => setSkipText(text.replace(/\D/g, "").slice(0, 2))}
              onBlur={commitSkip}
              onSubmitEditing={commitSkip}
              keyboardType="number-pad"
              returnKeyType="done"
              maxLength={2}
              selectTextOnFocus
              className={`h-[34px] w-12 rounded-md border px-2 text-center text-base ${tone.border} ${tone.text}`}
            />
            <Text className={`text-sm ${tone.muted}`}>s</Text>
          </View>
          <Text className={`text-xs ${tone.muted}`}>
            {gt`The back and forward buttons and double-taps on the picture's sides jump this many seconds (1–99)`}
          </Text>
          <View className="flex-row items-center">
            <Text className={`flex-1 text-sm ${tone.text}`}>{gt`Loop`}</Text>
            <Switch accessibilityLabel={gt`Loop`} value={props.loop} onValueChange={props.onLoop} />
          </View>
          {props.kind === "video" ? (
            <View className="flex-row items-center">
              <Text className={`flex-1 text-sm ${tone.text}`}>{gt`Dark mode`}</Text>
              <Switch
                accessibilityLabel={gt`Dark mode`}
                value={props.dark}
                onValueChange={props.onDark}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {panel === "speed" && !pills ? (
        <View
          accessibilityRole="menu"
          accessibilityLabel={gt`Playback speed`}
          className={`${card} flex-row flex-wrap justify-center gap-1 p-1.5`}
        >
          {PRESETS.map(pill)}
        </View>
      ) : null}
      <SeekBar
        t={props.t}
        d={props.d}
        tone={tone}
        frame={props.floating ? "h-[34px] justify-end pb-[9px]" : "h-[34px] justify-center"}
        onSeek={props.onSeek}
        onScrub={(t) => {
          setScrub(t);
          props.onScrub(t);
        }}
      />
      <View
        className="flex-row items-center"
        style={props.floating ? { paddingBottom: FLOATING_DECK_REACH } : null}
      >
        <DeckButton
          label={props.playing ? gt`Pause` : gt`Play`}
          icon={props.playing ? "pause.fill" : "play.fill"}
          tone={tone}
          floating={props.floating}
          onPress={props.onPlayPause}
        />
        <DeckButton
          label={props.muted ? gt`Unmute` : gt`Mute`}
          icon={props.muted ? "speaker.slash.fill" : "speaker.wave.2.fill"}
          tone={tone}
          floating={props.floating}
          size={16}
          onPress={props.onMute}
        />
        <Text className={`ml-1 font-t3-medium text-[13px] tabular-nums ${tone.text}`}>
          {shuttleClock(scrub ?? props.t)}
          <Text className={tone.muted}>{` / ${shuttleClock(props.d)}`}</Text>
        </Text>
        <View className="flex-1" />
        {pills ? (
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={gt`Playback speed`}
            className="flex-row gap-0.5"
          >
            {PRESETS.map(pill)}
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Playback speed ${{ speed: formatSpeed(props.rate) }}`}
            accessibilityState={{ expanded: panel === "speed" }}
            onPress={() => toggle("speed")}
            hitSlop={props.floating ? { top: 0, bottom: FLOATING_DECK_REACH } : undefined}
            className={`h-8 min-w-10 items-center justify-center rounded-md px-1.5 ${speedOn ? tone.accentBg : ""}`}
          >
            <Text className={`font-t3-medium text-[13px] ${speedOn ? tone.onAccent : tone.text}`}>
              {formatSpeed(props.rate)}
            </Text>
          </Pressable>
        )}
        <DeckButton
          label={gt`Settings`}
          icon="gearshape"
          tone={tone}
          floating={props.floating}
          active={panel === "settings"}
          onPress={() => toggle("settings")}
        />
        {props.fullscreen && props.rotatable ? (
          <DeckButton
            label={gt`Rotate`}
            icon="rotate.right"
            tone={tone}
            floating={props.floating}
            onPress={props.onRotate}
          />
        ) : null}
        {props.onFullscreen ? (
          <DeckButton
            label={props.fullscreen ? gt`Exit full screen` : gt`Full screen`}
            icon={
              props.fullscreen
                ? "arrow.down.right.and.arrow.up.left"
                : "arrow.up.left.and.arrow.down.right"
            }
            tone={tone}
            floating={props.floating}
            size={16}
            onPress={props.onFullscreen}
          />
        ) : null}
      </View>
    </View>
  );
}

/** gobackward.N / goforward.N for the Skip length, as iOS's own player draws them. */
export function SkipIcon(props: {
  readonly direction: -1 | 1;
  readonly seconds: number;
  readonly size: number;
  /** White over the picture (default), or the theme's ink on a card. */
  readonly ink?: "white" | "foreground";
}) {
  const base = props.direction < 0 ? "gobackward" : "goforward";
  const tint = props.ink === "foreground" ? "accent-foreground" : "accent-white";
  if (SKIP_SYMBOLS.has(props.seconds)) {
    return (
      <SymbolView
        name={symbol(`${base}.${props.seconds}`)}
        size={props.size}
        tintColorClassName={tint}
        type="monochrome"
      />
    );
  }
  return (
    <View className="items-center">
      <SymbolView
        name={symbol(base)}
        size={props.size - 6}
        tintColorClassName={tint}
        type="monochrome"
      />
      <Text
        className={`text-[11px] font-t3-bold ${props.ink === "foreground" ? "text-foreground" : "text-white"}`}
      >
        {props.seconds}
      </Text>
    </View>
  );
}

/**
 * The centre row over the picture: back, play/pause and forward, on round shades. The small player's arrangements have
 * 44 pt discs; stacked puts the skips under play/pause.
 */
export function ShuttleCenterRow(props: {
  readonly playing: boolean;
  readonly buffering: boolean;
  readonly skip: number;
  readonly arrangement?: FloatingControlsFit["arrangement"];
  readonly onPlayPause: () => void;
  readonly onSkip: (direction: -1 | 1) => void;
}) {
  const gt = useGT();
  const { arrangement = "full" } = props;
  const compact = arrangement !== "full";
  const shade = "rgba(16,18,22,0.6)";
  const disc = "items-center justify-center rounded-full active:opacity-70";
  const skipDisc = `${compact ? "size-[44px]" : "size-[52px]"} ${disc}`;
  const glyph = compact ? 20 : 28;
  const skipButton = (direction: -1 | 1, label: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => props.onSkip(direction)}
      className={skipDisc}
      style={{ backgroundColor: shade }}
    >
      <SkipIcon direction={direction} seconds={props.skip} size={glyph} />
    </Pressable>
  );
  const back = skipButton(-1, gt`Back ${{ seconds: props.skip }} seconds`);
  const forward = skipButton(1, gt`Forward ${{ seconds: props.skip }} seconds`);
  const play = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.playing ? gt`Pause` : gt`Play`}
      onPress={props.onPlayPause}
      className={`${compact ? "size-[44px]" : "size-16"} ${disc}`}
      style={{ backgroundColor: shade }}
    >
      {props.buffering ? (
        <ActivityIndicator color="#ffffff" />
      ) : (
        <SymbolView
          name={symbol(props.playing ? "pause.fill" : "play.fill")}
          size={glyph}
          tintColorClassName="accent-white"
          type="monochrome"
        />
      )}
    </Pressable>
  );
  const gap = compact ? "gap-[8px]" : "gap-7";
  if (arrangement === "playOnly") return play;
  if (arrangement === "stacked") {
    return (
      <View pointerEvents="box-none" className={`items-center ${gap}`}>
        {play}
        <View pointerEvents="box-none" className={`flex-row ${gap}`}>
          {back}
          {forward}
        </View>
      </View>
    );
  }
  return (
    <View pointerEvents="box-none" className={`flex-row items-center ${gap}`}>
      {back}
      {play}
      {forward}
    </View>
  );
}
