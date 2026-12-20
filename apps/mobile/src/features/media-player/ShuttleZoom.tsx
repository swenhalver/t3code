import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { BackGestureBlocker } from "../../native/BackGestureBlocker";
import {
  pannedZoom,
  pictureInFrame,
  pinchedZoom,
  settledZoom,
  UNZOOMED,
  type Zoom,
} from "./shuttleZoomGeometry";

const SETTLE = { duration: 220 };

/**
 * A video's picture that two fingers zoom and, once zoomed, one finger moves. It follows them on the UI thread. These
 * gestures take only what is theirs: a tap, a button's press and a drag at 1× stay with React Native's touches, which a
 * pinch or a drag of the zoomed picture cancels as it begins. Only the picture scales, not what lies over it.
 */
export function ShuttleZoom(props: {
  readonly picture: ReactNode;
  /** The picture's shape, null until known. */
  readonly aspect: number | null;
  /** Where the picture lies in here at 1× (default: everywhere). Zoomed, it spreads over the rest. */
  readonly frame?: ViewStyle;
  /** Another value returns it to 1×; so does another width. */
  readonly resetKey: string;
  /** How far a finger moves before it drags the zoomed picture. Below 10 it wins over a scrolling list. */
  readonly dragDistance: number;
  readonly zoomed: boolean;
  /** It went past 1×, or came to rest there again. */
  readonly onZoomed: (zoomed: boolean) => void;
  readonly onFrame: (size: { readonly width: number; readonly height: number }) => void;
  /** Over the middle of the picture. */
  readonly children: ReactNode;
}) {
  const [frame, setFrame] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const { aspect } = props;
  const place = useDerivedValue(() => ({
    middle: { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 },
    picture: pictureInFrame(frame, aspect),
  }));
  const zoom = useSharedValue(UNZOOMED);
  const pinching = useSharedValue(false);
  const toldZoomed = useSharedValue(false);
  const pinchStart = useSharedValue({
    zoom: UNZOOMED,
    between: { x: 0, y: 0 },
    scale: 1,
    fingers: 0,
  });
  const panStart = useSharedValue({ zoom: UNZOOMED, x: 0, y: 0 });

  const onZoomed = useEffectEvent((zoomed: boolean) => props.onZoomed(zoomed));
  const { width } = frame;
  const { resetKey, dragDistance } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another file, full screen or another width starts over at 1×
  useEffect(() => {
    zoom.set(UNZOOMED);
    toldZoomed.set(false);
    onZoomed(false);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- they only say when to start over
  }, [resetKey, width, zoom, toldZoomed]);

  const [gesture] = useState(() => {
    const tell = (zoomed: boolean) => {
      "worklet";
      if (toldZoomed.get() === zoomed) return;
      toldZoomed.set(zoomed);
      runOnJS(onZoomed)(zoomed);
    };
    const settle = () => {
      "worklet";
      const rest = settledZoom(zoom.get(), place.get().picture);
      zoom.set(withTiming<Zoom>(rest, SETTLE));
      tell(rest.scale > 1);
    };
    const between = (event: { readonly focalX: number; readonly focalY: number }) => {
      "worklet";
      const { middle } = place.get();
      return { x: event.focalX - middle.x, y: event.focalY - middle.y };
    };
    const pinch = Gesture.Pinch()
      .onStart((event) => {
        pinching.set(true);
        pinchStart.set({
          zoom: zoom.get(),
          between: between(event),
          scale: event.scale,
          fingers: event.numberOfPointers,
        });
      })
      .onUpdate((event) => {
        const start = pinchStart.get();
        if (event.numberOfPointers !== start.fingers) {
          // A lifted or added finger moves the point between them at once: go on from here.
          pinchStart.set({
            zoom: zoom.get(),
            between: between(event),
            scale: event.scale,
            fingers: event.numberOfPointers,
          });
          return;
        }
        const next = pinchedZoom(
          start,
          { between: between(event), scale: event.scale / start.scale },
          place.get().picture,
        );
        zoom.set(next);
        if (next.scale > 1) tell(true);
      })
      .onEnd(() => {
        pinching.set(false);
        // A finger still down drags on from here.
        panStart.set({ ...panStart.get(), zoom: zoom.get() });
        settle();
      });
    const pan = Gesture.Pan()
      .minDistance(dragDistance)
      .onTouchesDown((_event, manager) => {
        // At 1× one finger scrolls the chat, or swipes full screen down.
        if (zoom.get().scale <= 1) manager.fail();
      })
      .onStart((event) => {
        panStart.set({ zoom: zoom.get(), x: event.translationX, y: event.translationY });
      })
      .onUpdate((event) => {
        if (pinching.get()) {
          panStart.set({ zoom: zoom.get(), x: event.translationX, y: event.translationY });
          return;
        }
        const start = panStart.get();
        zoom.set(
          pannedZoom(
            start.zoom,
            { x: event.translationX - start.x, y: event.translationY - start.y },
            place.get().picture,
          ),
        );
      })
      .onEnd(() => {
        if (!pinching.get()) settle();
      });
    return Gesture.Simultaneous(pinch, pan);
  });
  const zoomStyle = useAnimatedStyle(() => {
    const { scale, x, y } = zoom.get();
    return { transform: [{ translateX: x }, { translateY: y }, { scale }] };
  });

  return (
    <BackGestureBlocker active={props.zoomed} style={StyleSheet.absoluteFill}>
      <GestureDetector gesture={gesture}>
        <View className="flex-1" collapsable={false}>
          <View
            pointerEvents="box-none"
            className="items-center justify-center"
            style={props.frame ?? StyleSheet.absoluteFill}
            onLayout={(event) => {
              const { layout } = event.nativeEvent;
              setFrame(layout);
              props.onFrame({ width: layout.width, height: layout.height });
            }}
          >
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, zoomStyle]}>
              {props.picture}
            </Animated.View>
            {props.children}
          </View>
        </View>
      </GestureDetector>
    </BackGestureBlocker>
  );
}
