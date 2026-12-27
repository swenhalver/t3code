import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resolveMarkdownMediaPreview } from "./markdownMedia";
import { audioPlayerKey, audioPreviewSource, mediaPlayerKey } from "./mediaPlayerSource";
import { mediaVideoThumbnailKey } from "./videoPreviewSource";

const preview = (href: string, imageEmbed: boolean) => {
  const media = resolveMarkdownMediaPreview(href, {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    workspaceRoot: "/work",
    imageEmbed,
  });
  if (media === null) throw new Error(`no preview for ${href}`);
  return media;
};

describe("a link's player key", () => {
  it("is its embedded video's, so a playing video carries on", () => {
    const linked = preview("/work/out/film.mp4", false);
    const embedded = preview("/work/out/film.mp4", true);
    if (linked.kind !== "video" || embedded.kind !== "video") throw new Error("not a video");
    expect(mediaPlayerKey(linked.source)).toBe(mediaVideoThumbnailKey(embedded.source));
  });

  it("is its embedded audio's", () => {
    const linked = preview("/work/out/take.m4a", false);
    if (linked.kind !== "audio") throw new Error("not audio");
    const source = audioPreviewSource(linked.source);
    expect(source).not.toBeNull();
    expect(mediaPlayerKey(source!)).toBe(audioPlayerKey(linked.source));
  });

  it("is for audio only: other documents keep the system viewer", () => {
    const linked = preview("/work/out/notes.pdf", false);
    if (linked.kind !== "pdf") throw new Error("not a pdf");
    expect(audioPreviewSource(linked.source)).toBeNull();
  });
});
