import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { GestureDetector, type PanGesture } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { floatingControlsFit, type FloatingSize } from "./floatingPlayerGeometry";
import { ShuttleCenterRow } from "./ShuttleDeck";

const FADE = { duration: 160, reduceMotion: ReduceMotion.System } as const;

/**
 * How the floating video's controls look and sit: across the middle of a dimmed picture, with the seek line along its
 * foot. It only draws; when they show and what they do is FloatingVideoPlayer's.
 */
export function FloatingControlsLayout(props: {
  readonly size: FloatingSize;
  readonly shown: boolean;
  readonly playing: boolean;
  readonly buffering: boolean;
  readonly skip: number;
  /** Moves the player. Covers everything here but the seek line. */
  readonly drag: PanGesture;
  readonly picture: ReactNode;
  readonly renderSeek: (fit: { readonly time: boolean }) => ReactNode;
  readonly onPlayPause: () => void;
  readonly onSkip: (direction: -1 | 1) => void;
  readonly onFullscreen: () => void;
  readonly onClose: () => void;
}) {
  const { shown } = props;
  const gt = useGT();
  const fit = floatingControlsFit(props.size);
  const opacity = useDerivedValue(() => withTiming(shown ? 1 : 0, FADE));
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <>
      <GestureDetector gesture={props.drag}>
        <View collapsable={false} className="flex-1 overflow-hidden rounded-[6px]">
          {props.picture}
          {props.buffering && !shown ? (
            <View
              pointerEvents="none"
              className="absolute items-center justify-center"
              style={place(fit.row)}
            >
              <View
                className="items-center justify-center rounded-full"
                // The size of the play button that takes its place.
                style={{
                  width: fit.row.height,
                  height: fit.row.height,
                  backgroundColor: "rgba(16,18,22,0.6)",
                }}
              >
                <ActivityIndicator color="#ffffff" />
              </View>
            </View>
          ) : null}
          <Animated.View
            pointerEvents={shown ? "box-none" : "none"}
            accessibilityElementsHidden={!shown}
            className="absolute inset-0"
            style={fade}
          >
            <View
              pointerEvents="none"
              className="absolute inset-0"
              style={{ backgroundColor: "rgba(0,0,0,0.3)" }}
            />
            {/* Dark enough to read the white seek line over a white picture. */}
            <View
              pointerEvents="none"
              className="absolute right-0 bottom-0 left-0"
              style={{
                top: Math.max(0, fit.seek.y - 20),
                experimental_backgroundImage:
                  "linear-gradient(to top, rgba(0,0,0,0.7) 0%, rgba(0,0,0,0.5) 60%, rgba(0,0,0,0) 100%)",
              }}
            />
            <CornerButton
              at={fit.fullscreen}
              label={gt`Full screen`}
              onPress={props.onFullscreen}
              icon="arrow.up.left.and.arrow.down.right"
            />
            <View
              pointerEvents="box-none"
              className="absolute items-center justify-center"
              style={place(fit.row)}
            >
              <ShuttleCenterRow
                playing={props.playing}
                buffering={props.buffering}
                skip={props.skip}
                compact={fit.compact}
                skips={fit.skips}
                onPlayPause={props.onPlayPause}
                onSkip={props.onSkip}
              />
            </View>
            <CornerButton
              at={fit.close}
              label={gt`Close player`}
              onPress={props.onClose}
              icon="xmark"
            />
          </Animated.View>
        </View>
      </GestureDetector>
      {/* Beside the dragged view, not in it, so a drag along the line never reaches the gesture that moves the player. */}
      <Animated.View
        pointerEvents={shown ? "box-none" : "none"}
        accessibilityElementsHidden={!shown}
        className="absolute"
        style={[place(fit.seek), fade]}
      >
        {props.renderSeek(fit)}
      </Animated.View>
    </>
  );
}

const place = (box: { x: number; y: number; width: number; height: number }) => ({
  left: box.x,
  top: box.y,
  width: box.width,
  height: box.height,
});

/** A 36 pt dark disc in a 44 pt target. */
function CornerButton(props: {
  readonly at: Parameters<typeof place>[0];
  readonly label: string;
  readonly icon: "xmark" | "arrow.up.left.and.arrow.down.right";
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className="absolute items-center justify-center active:opacity-70"
      style={place(props.at)}
    >
      <View
        className="size-[36px] items-center justify-center rounded-full"
        style={{ backgroundColor: "rgba(16,18,22,0.6)" }}
      >
        <SymbolView
          name={props.icon}
          size={15}
          weight="semibold"
          tintColor="#ffffff"
          type="monochrome"
        />
      </View>
    </Pressable>
  );
}
