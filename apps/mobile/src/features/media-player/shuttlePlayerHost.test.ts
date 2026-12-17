import { describe, expect, it } from "vite-plus/test";

import { shuttleDarkScope, shuttleIntrinsicSize } from "./shuttlePlayerHost";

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
