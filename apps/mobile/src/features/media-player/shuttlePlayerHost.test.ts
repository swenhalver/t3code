import { describe, expect, it } from "vite-plus/test";

import {
  parseShuttleMessage,
  shuttleDarkScope,
  shuttleIntrinsicSize,
  shuttlePlayerPage,
  type ShuttleHostConfig,
} from "./shuttlePlayerHost";

const PREFIX = "t3-shuttle-dark:";
const scope = { environmentId: "env", threadId: "t1", projectId: "p1", projectIsScratch: false };

describe("shuttleDarkScope", () => {
  it("saves dark mode per project, per thread in the scratch project, and once otherwise", () => {
    expect(shuttleDarkScope(scope).key).toBe(`${PREFIX}project:env:p1`);
    expect(shuttleDarkScope({ ...scope, projectIsScratch: true }).key).toBe(
      `${PREFIX}thread:env:t1`,
    );
    expect(shuttleDarkScope(null).key).toBe(`${PREFIX}other`);
  });
});

describe("shuttlePlayerPage", () => {
  it("keeps a hostile title inside its script", () => {
    const config: ShuttleHostConfig = {
      src: "https://host/api/assets/a.b",
      kind: "video",
      title: "</script><script>alert(1)</script>",
      environmentId: "env",
      darkScope: shuttleDarkScope(scope),
      autoplay: false,
      growable: true,
      theme: { scheme: "dark", vars: {} },
    };
    const page = shuttlePlayerPage(config);
    expect(page).not.toContain("</script><script>alert(1)");
    expect(page).toContain("\\u003c/script>");
  });
});

describe("parseShuttleMessage", () => {
  it("accepts the page's messages and drops malformed ones", () => {
    expect(parseShuttleMessage('{"type":"layout","aspect":-1,"deck":80,"extra":0}')).toEqual({
      type: "layout",
      aspect: null,
      deck: 80,
      extra: 0,
    });
    expect(parseShuttleMessage('{"type":"layout","deck":"80","extra":0}')).toBeNull();
    expect(parseShuttleMessage("not json")).toBeNull();
    expect(parseShuttleMessage('{"type":"fullscreen","t":12.5,"rate":"2","playing":true}')).toEqual(
      { type: "fullscreen", t: 12.5, rate: 1, playing: true },
    );
    expect(parseShuttleMessage('{"type":"dark","on":1}')).toEqual({ type: "dark", on: false });
  });
});

describe("shuttleIntrinsicSize", () => {
  it("fits a portrait video under the height cap and adds the deck", () => {
    expect(
      shuttleIntrinsicSize({
        kind: "video",
        availableWidth: 400,
        aspect: 9 / 16,
        deck: 80,
        extra: 0,
        maxPictureHeight: 320,
      }),
    ).toEqual({ width: 180, height: 400 });
    expect(
      shuttleIntrinsicSize({
        kind: "audio",
        availableWidth: 400,
        aspect: null,
        deck: 86,
        extra: 120,
        maxPictureHeight: 320,
      }),
    ).toEqual({ width: 400, height: 206 });
  });
});
