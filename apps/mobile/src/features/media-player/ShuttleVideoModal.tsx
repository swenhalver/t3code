import { useEffect, useEffectEvent, useState } from "react";

import { loadLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import { isAudioPreview, mediaPlayerKey } from "../../lib/mediaPlayerSource";
import { mediaVideoPreviewUri, type VideoPreviewSource } from "../../lib/videoPreviewSource";
import { refreshAssetUrl } from "../../state/assets";
import { shuttleCacheKey, ShuttleFullscreen } from "./ShuttlePlayer";

/**
 * A video tile, or a link to a video or audio file, opened full screen in the T3 Shuttle Player (it replaces AVKit's
 * player). It plays the same item as an embedded player of the file would, so it carries on in the now-playing bar
 * once minimized. A draft not sent yet plays from this device through the media cache.
 */
export function ShuttleVideoModal(props: {
  readonly source: VideoPreviewSource;
  readonly onRequestClose: () => void;
}) {
  const { source } = props;
  const media = source.type === "media" ? source : null;
  const [uri, setUri] = useState<string | null>(
    media !== null && "uri" in media ? media.uri : null,
  );
  const [failed, setFailed] = useState(false);
  // Mints a fresh URL for each presentation: a cached link may have expired while the app was suspended.
  const resolve = useEffectEvent(async (): Promise<string | null> => {
    if (media === null) return null;
    if (!("resource" in media)) return media.uri;
    const url = await refreshAssetUrl(media.environmentId, media.resource).catch(() => null);
    return mediaVideoPreviewUri(media, url);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the file's URL once per presentation and holds a draft's file until it closes
  useEffect(() => {
    if (uri !== null) return;
    const controller = new AbortController();
    let dispose: (() => void) | undefined;
    const next =
      source.type === "local"
        ? loadLocalAttachmentPreview(source.attachment, controller.signal).then((file) => {
            if (controller.signal.aborted) file?.dispose();
            else dispose = file?.dispose;
            return file?.uri ?? null;
          })
        : resolve();
    void next.then(
      (value) => {
        if (controller.signal.aborted) return;
        if (value === null) setFailed(true);
        else setUri(value);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => {
      controller.abort();
      dispose?.();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per presentation.
  }, []);

  return (
    <ShuttleFullscreen
      uri={uri}
      kind={isAudioPreview(source) ? "audio" : "video"}
      cacheKey={mediaPlayerKey(source)}
      streamKey={uri === null ? undefined : shuttleCacheKey(uri)}
      failed={failed}
      title={media?.name ?? (source.type === "local" ? source.attachment.name : "")}
      environmentId={media !== null && "environmentId" in media ? media.environmentId : null}
      actionsSource={media?.actionsSource}
      resolveUri={media !== null && "resource" in media ? resolve : undefined}
      onExit={() => props.onRequestClose()}
    />
  );
}
