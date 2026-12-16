import { useEffect, useEffectEvent, useState } from "react";

import { mediaVideoPreviewUri, type MediaVideoPreviewSource } from "../../lib/videoPreviewSource";
import { refreshAssetUrl } from "../../state/assets";
import { ShuttleFullscreen } from "./ShuttlePlayer";

/**
 * A video tile opened full screen in the T3 Shuttle Player (it replaces AVKit's player for files from T3's server).
 * Inline players pause while it is open, as they did for AVKit.
 */
export function ShuttleVideoModal(props: {
  readonly source: MediaVideoPreviewSource;
  readonly onRequestClose: () => void;
}) {
  const { source } = props;
  const [uri, setUri] = useState<string | null>("uri" in source ? source.uri : null);
  const [failed, setFailed] = useState(false);
  // Mints a fresh URL for each presentation: a cached link may have expired while the app was suspended.
  const resolve = useEffectEvent(async (): Promise<string | null> => {
    if (!("resource" in source)) return source.uri;
    const url = await refreshAssetUrl(source.environmentId, source.resource).catch(() => null);
    return mediaVideoPreviewUri(source, url);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the file's signed URL once per presentation
  useEffect(() => {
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
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per presentation.
  }, []);

  return (
    <ShuttleFullscreen
      uri={uri}
      failed={failed}
      title={source.name}
      environmentId={"environmentId" in source ? source.environmentId : null}
      actionsSource={source.actionsSource}
      resolveUri={"resource" in source ? resolve : undefined}
      onExit={() => props.onRequestClose()}
    />
  );
}
