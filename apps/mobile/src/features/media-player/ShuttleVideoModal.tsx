import { T, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Modal, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MediaPreviewHeader } from "../../components/MediaPreviewHeader";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { fullscreenVideoClosed, fullscreenVideoOpened } from "../../lib/videoAudioSession";
import { mediaVideoPreviewUri, type MediaVideoPreviewSource } from "../../lib/videoPreviewSource";
import { refreshAssetUrl } from "../../state/assets";
import { useMediaActions } from "../../state/mediaActions";
import { ShuttlePlayer } from "./ShuttlePlayer";

/**
 * Full-screen video in the T3 Shuttle Player (it replaces AVKit's player for files from T3's server). The title bar
 * keeps the app's media actions (save, share). Inline players pause while it is open, as they did for AVKit.
 */
export function ShuttleVideoModal(props: {
  readonly source: MediaVideoPreviewSource;
  readonly onRequestClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { source } = props;
  const media = useMediaActions(source.actionsSource, props.onRequestClose);
  const [uri, setUri] = useState<string | null>("uri" in source ? source.uri : null);
  const [failed, setFailed] = useState(false);
  // Mints a fresh URL for each presentation: a cached link may have expired while the app was suspended.
  const resolve = useEffectEvent(async (): Promise<string | null> => {
    if (!("resource" in source)) return source.uri;
    const url = await refreshAssetUrl(source.environmentId, source.resource).catch(() => null);
    return mediaVideoPreviewUri(source, url);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the file's signed URL once per presentation and marks full-screen video open for inline players
  useEffect(() => {
    fullscreenVideoOpened();
    let live = true;
    if (uri === null) {
      void resolve().then((next) => {
        if (!live) return;
        if (next === null) setFailed(true);
        else setUri(next);
      });
    }
    return () => {
      live = false;
      fullscreenVideoClosed();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per presentation.
  }, []);

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      supportedOrientations={["portrait", "landscape-left", "landscape-right"]}
      onRequestClose={props.onRequestClose}
      statusBarTranslucent
    >
      <View
        className="flex-1 bg-black"
        style={{ paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 8) }}
      >
        <MediaPreviewHeader
          title={source.name}
          media={media}
          closeAccessibilityLabel={gt`Close video`}
          onClose={props.onRequestClose}
        />
        <View className="flex-1 px-2">
          {uri !== null ? (
            <ShuttlePlayer
              uri={uri}
              kind="video"
              title={source.name}
              environmentId={"environmentId" in source ? source.environmentId : null}
              layout="fill"
              fullscreen
              autoPlay
              paused={media.sharing}
              resolveUri={"resource" in source ? resolve : undefined}
            />
          ) : (
            <View className="flex-1 items-center justify-center gap-3 px-6">
              {failed ? (
                <AppText className="text-center text-sm text-white/80">
                  <T>Could not load this video. Check the connection and try again.</T>
                </AppText>
              ) : (
                <AppActivityIndicator color="#ffffff" accessibilityLabel={gt`Loading video`} />
              )}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}
