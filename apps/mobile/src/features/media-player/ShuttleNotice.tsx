import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { AccessibilityInfo, View, type DimensionValue } from "react-native";

import { AppText } from "../../components/ui/AppText";
import type { ShuttleVideoHandle } from "./ShuttleVideoView";

/** A short note over a player's picture, one at a time. */
export function useShuttleNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (text: string, ms: number) => {
    setNotice(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), ms);
  };
  return { notice, show };
}

export function ShuttleNotice(props: { readonly text: string; readonly top?: DimensionValue }) {
  return (
    <View
      pointerEvents="none"
      className="absolute self-center rounded-md px-2.5 py-1"
      style={{ top: props.top ?? "11%", backgroundColor: "rgba(16,18,22,0.8)" }}
    >
      <AppText className="font-t3-medium text-sm tabular-nums text-white">{props.text}</AppText>
    </View>
  );
}

/** The deck's Copy frame for the picture `video` is the ref of. Taps while one is being copied do nothing. */
export function useCopyFrame(show: (text: string, ms: number) => void) {
  const gt = useGT();
  const video = useRef<ShuttleVideoHandle>(null);
  const copying = useRef(false);
  const copyFrame = async () => {
    if (video.current === null || copying.current) return;
    copying.current = true;
    const copied = await video.current.copyFrame().catch(() => null);
    copying.current = false;
    const text =
      copied === null
        ? gt`Could not capture this frame`
        : copied
          ? gt`Frame copied`
          : gt`Wait for a video frame`;
    show(text, copied === null ? 2400 : copied ? 1200 : 1800);
    AccessibilityInfo.announceForAccessibility(text);
  };
  return { video, copyFrame: () => void copyFrame() };
}
