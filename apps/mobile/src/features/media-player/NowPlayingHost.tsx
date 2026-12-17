import { useEffect } from "react";
import { View } from "react-native";

import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import {
  connectNowPlayingPlayer,
  endNowPlaying,
  reportNowPlaying,
  reportNowPlayingPlaying,
  wasCarrierAdopted,
  useNowPlaying,
  type NowPlayingItem,
} from "./nowPlaying";
import {
  forgetShuttlePosition,
  shuttleCarrierCommand,
  shuttleCarrierStop,
  subscribeShuttleCarrier,
} from "./shuttleCarrier";
import { ShuttlePlayer } from "./ShuttlePlayer";
import { shuttlePlaybackChanged } from "./shuttlePositionSession";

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
  if (item.carrierId !== undefined) {
    return <NowPlayingCarrier key={item.carrierId} item={item} carrierId={item.carrierId} />;
  }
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

/**
 * The bar's player when the app's native carrier plays the item on (iOS): it already runs in step with the film the
 * thread was playing, so there is nothing to load. Holds the audio session while the item lasts and drives the
 * carrier from the bar; the lock screen drives it directly.
 */
function NowPlayingCarrier(props: { readonly item: NowPlayingItem; readonly carrierId: string }) {
  const { carrierId, item } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the audio session for the native carrier and relays its state and the bar's commands while the item lasts
  useEffect(() => {
    let playing = item.start.playing;
    let counted = false;
    const count = (now: boolean) => {
      if (counted === now) return;
      counted = now;
      shuttlePlaybackChanged(now);
    };
    count(playing);
    const token = acquireAudioSession("playback", () => {
      // Another player took the sound; one item at a time. An inline player taking this one back does not pause it.
      if (!wasCarrierAdopted(carrierId)) shuttleCarrierCommand(carrierId, "pause");
    });
    if (isAudioSessionOwner(token)) {
      void activateAudioSession(token, { backgroundPlayback: true, mixWithOthers: true }).catch(
        () => {},
      );
    }
    const unsubscribe = subscribeShuttleCarrier((event) => {
      if (event.id !== carrierId) return;
      if (!("playing" in event)) {
        // Replaced by another film or failed.
        endNowPlaying(carrierId);
        return;
      }
      playing = event.playing;
      count(playing);
      reportNowPlaying({ t: event.t, rate: event.rate, playing: event.playing, d: event.d });
    });
    connectNowPlayingPlayer((command) => {
      if (command === "forget") {
        forgetShuttlePosition(item.key);
        shuttleCarrierStop(carrierId, false);
        return;
      }
      shuttleCarrierCommand(carrierId, command);
    });
    return () => {
      unsubscribe();
      connectNowPlayingPlayer(null);
      count(false);
      if (wasCarrierAdopted(carrierId)) {
        // The inline player takes the session over as it adopts the carrier; until then it must stay active.
        setTimeout(() => void releaseAudioSession(token).catch(() => {}), 10_000);
        return;
      }
      shuttleCarrierStop(carrierId, false);
      void releaseAudioSession(token).catch(() => {});
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one controller per carried item (keyed by its carrier)
  }, []);
  return null;
}
