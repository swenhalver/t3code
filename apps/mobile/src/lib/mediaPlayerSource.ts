import type { FilePreviewItem } from "../components/ui/FilePreviewModal.types";
import { filePreviewKey } from "./filePreviewGallery";
import {
  videoPreviewKey,
  type MediaVideoPreviewSource,
  type VideoPreviewSource,
} from "./videoPreviewSource";

/** The Shuttle player's key for an audio file. */
export function audioPlayerKey(source: FilePreviewItem): string {
  return JSON.stringify(["media-audio", filePreviewKey(source)]);
}

export function isAudioPreview(source: VideoPreviewSource): boolean {
  return source.type === "media" && source.mimeType.startsWith("audio/");
}

/**
 * The Shuttle player's key for a file in the full-screen viewer: the same as its embedded player's, so a link to a
 * file that is already playing carries it on.
 */
export function mediaPlayerKey(source: VideoPreviewSource): string {
  return source.type === "media" && isAudioPreview(source)
    ? audioPlayerKey({ ...source, kind: "document" })
    : videoPreviewKey(source);
}

/** An audio link's file as a source for the Shuttle player's full-screen viewer; null for anything else. */
export function audioPreviewSource(source: FilePreviewItem): MediaVideoPreviewSource | null {
  const { mimeType } = source;
  if (mimeType === undefined || !mimeType.startsWith("audio/")) return null;
  const common = {
    type: "media" as const,
    name: source.name ?? "",
    mimeType,
    ...(source.srcFragment ? { srcFragment: source.srcFragment } : {}),
    ...(source.actionsSource ? { actionsSource: source.actionsSource } : {}),
  };
  if ("uri" in source) return { ...common, uri: source.uri };
  if (!("resource" in source)) return null;
  const { environmentId, resource } = source;
  return resource._tag === "media-file" ||
    resource._tag === "draft-workspace-file" ||
    resource._tag === "attachment"
    ? { ...common, environmentId, resource }
    : null;
}
