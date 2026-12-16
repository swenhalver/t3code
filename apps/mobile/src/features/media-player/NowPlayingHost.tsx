import { View } from "react-native";

import {
  connectNowPlayingPlayer,
  reportNowPlaying,
  reportNowPlayingPlaying,
  useNowPlaying,
} from "./nowPlaying";
import { ShuttlePlayer } from "./ShuttlePlayer";

// Carries the sound only; a WebView with no size would not load.
const HIDDEN = {
  position: "absolute",
  left: 0,
  top: 0,
  width: 2,
  height: 2,
  opacity: 0.01,
  overflow: "hidden",
} as const;

/** The player that carries a thread's media on after its screen was left; mounted once at the app's root. */
export function NowPlayingHost() {
  const item = useNowPlaying();
  if (item === null) return null;
  return (
    <View pointerEvents="none" accessibilityElementsHidden style={HIDDEN}>
      <ShuttlePlayer
        key={`${item.threadId}:${item.key}`}
        uri={item.uri}
        kind="audio"
        title={item.title}
        layout="intrinsic"
        autoPlay={item.start.playing}
        start={item.start}
        cacheKey={item.key}
        environmentId={item.environmentId}
        resolveUri={item.resolveUri}
        onState={reportNowPlaying}
        onPlayingChange={reportNowPlayingPlaying}
        connect={connectNowPlayingPlayer}
      />
    </View>
  );
}
