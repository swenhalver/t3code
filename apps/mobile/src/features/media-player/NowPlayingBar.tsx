import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import {
  closeNowPlaying,
  openNowPlayingThread,
  toggleNowPlaying,
  useNowPlaying,
  useNowPlayingProgress,
  type NowPlayingItem,
} from "./nowPlaying";

/** The bar's height, progress line included: the screen moves its content down by this much. */
export const NOW_PLAYING_BAR_HEIGHT = 54;

function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${secs}` : `${minutes}:${secs}`;
}

/** Whether the bar shows on a screen for `threadId` (null: a screen that is no thread). */
export function useNowPlayingBarShown(threadId: string | null) {
  const item = useNowPlaying();
  return item !== null && item.threadId !== threadId;
}

/** Media still playing from another thread, pinned under the screen's header. */
export function NowPlayingBar(props: { readonly top: number; readonly threadId: string | null }) {
  const item = useNowPlaying();
  if (item === null || item.threadId === props.threadId) return null;
  return <NowPlayingBarContent item={item} top={props.top} />;
}

function NowPlayingBarContent(props: { readonly item: NowPlayingItem; readonly top: number }) {
  const { item } = props;
  const gt = useGT();
  const progress = useNowPlayingProgress();
  const fraction = progress.d ? Math.min(1, Math.max(0, progress.t / progress.d)) : 0;
  const title = item.threadTitle ? `${item.title} · ${item.threadTitle}` : item.title;
  return (
    <View
      accessibilityRole="toolbar"
      accessibilityLabel={gt`Now playing`}
      className="absolute right-0 left-0 border-b border-border-subtle bg-card"
      style={{ top: props.top, height: NOW_PLAYING_BAR_HEIGHT }}
    >
      <View className="flex-1 flex-row items-center pl-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ title }}`}
          accessibilityHint={gt`Opens the thread it is playing from`}
          className="min-w-0 flex-1 flex-row items-center gap-3 self-stretch active:opacity-70"
          onPress={openNowPlayingThread}
        >
          <SymbolView
            name="waveform"
            size={18}
            tintColorClassName="accent-primary"
            type="monochrome"
          />
          <View className="min-w-0 flex-1">
            <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
              {title}
            </Text>
            {item.projectTitle ? (
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {item.projectTitle}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <Text className="pl-2 text-xs tabular-nums text-foreground-secondary">
          {clock(progress.t)}
        </Text>
        <BarButton
          label={progress.playing ? gt`Pause` : gt`Play`}
          icon={progress.playing ? "pause.fill" : "play.fill"}
          onPress={toggleNowPlaying}
        />
        <BarButton label={gt`Stop and close`} icon="xmark" onPress={closeNowPlaying} />
      </View>
      <View className="h-0.5 bg-subtle">
        <View className="h-full bg-primary" style={{ width: `${fraction * 100}%` }} />
      </View>
    </View>
  );
}

function BarButton(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      className="h-11 w-11 items-center justify-center active:opacity-70"
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={15}
        tintColorClassName="accent-foreground"
        type="monochrome"
      />
    </Pressable>
  );
}
