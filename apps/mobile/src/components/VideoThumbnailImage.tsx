import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Image } from "expo-image";
import { useIsFocused } from "@react-navigation/native";
import type { VideoThumbnail } from "expo-video";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import type { DraftComposerFileAttachment } from "../lib/composerImages";
import { useShuttleThreadDark } from "../features/media-player/shuttleDark";
import { loadLocalAttachmentPreview } from "../lib/localAttachmentPreview";
import { cachedVideoThumbnail, loadVideoThumbnail } from "../lib/videoThumbnails";

interface VideoThumbnailTarget {
  readonly cacheKey: string;
  readonly source: string | DraftComposerFileAttachment;
}

// Plain-object keys compare structurally (Effect `Equal`/`Hash`).
const videoThumbnailAtom = Atom.family((target: VideoThumbnailTarget) =>
  Atom.make(
    Effect.promise((signal) =>
      loadVideoThumbnail(
        target.cacheKey,
        async (sourceSignal) =>
          typeof target.source === "string"
            ? { uri: target.source, dispose: () => undefined }
            : loadLocalAttachmentPreview(target.source, sourceSignal),
        signal,
      ),
    ),
  ).pipe(Atom.withLabel(`video-thumbnail:${target.cacheKey}`)),
);

const noVideoThumbnail = Atom.make(AsyncResult.initial<VideoThumbnail | null>()).pipe(
  Atom.withLabel("video-thumbnail:none"),
);

export function VideoThumbnailImage(props: {
  readonly cacheKey: string;
  readonly source: string | DraftComposerFileAttachment | null;
  readonly contentFit?: "cover" | "contain";
}) {
  const { cacheKey, source } = props;
  // Extraction starts only while the screen is focused; leaving it skips queued loads.
  const isFocused = useIsFocused();
  const loaded = useAtomValue(
    source && isFocused ? videoThumbnailAtom({ cacheKey, source }) : noVideoThumbnail,
  );
  const thumbnail =
    (loaded._tag === "Success" ? loaded.value : null) ?? cachedVideoThumbnail(cacheKey);

  // iOS draws a frame object the moment its prop is set, with the contentFit the view has then,
  // and a later contentFit never refits it. Send the frame after mount so contentFit is set first.
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const contentFit = props.contentFit ?? "cover";
  const dark = useShuttleThreadDark();
  const image = (
    <Image
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setBox({ width, height });
      }}
      source={box ? thumbnail : null}
      style={StyleSheet.absoluteFill}
      contentFit={contentFit}
      recyclingKey={cacheKey}
      accessible={false}
    />
  );
  if (!dark || !thumbnail || !box) return image;
  const picture = pictureRect(thumbnail, box, contentFit);
  return (
    <>
      {image}
      <InvertedPicture picture={picture} thumbnail={thumbnail} contentFit={contentFit} />
    </>
  );
}

function pictureRect(
  frame: { readonly width: number; readonly height: number },
  box: { readonly width: number; readonly height: number },
  contentFit: "cover" | "contain",
) {
  if (contentFit === "cover" || frame.width <= 0 || frame.height <= 0) {
    return { left: 0, top: 0, width: box.width, height: box.height };
  }
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}

/**
 * The player's dark mode for a thumbnail: CSS invert(1) hue-rotate(180deg) on the picture only. iOS views have no
 * invert filter, so white "difference" over the picture inverts it, and the frame again in "hue" restores its hues.
 */
function InvertedPicture(props: {
  readonly picture: { left: number; top: number; width: number; height: number };
  readonly thumbnail: VideoThumbnail;
  readonly contentFit: "cover" | "contain";
}) {
  const [laidOut, setLaidOut] = useState(false);
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
      <View
        style={{
          position: "absolute",
          ...props.picture,
          backgroundColor: "#ffffff",
          mixBlendMode: "difference",
        }}
      />
      <Image
        onLayout={() => setLaidOut(true)}
        source={laidOut ? props.thumbnail : null}
        style={[StyleSheet.absoluteFill, { mixBlendMode: "hue" }]}
        contentFit={props.contentFit}
        accessible={false}
      />
    </View>
  );
}
