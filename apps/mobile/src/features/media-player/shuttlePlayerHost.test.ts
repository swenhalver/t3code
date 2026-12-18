import { describe, expect, it } from "vite-plus/test";

import { shuttleDarkScope, shuttleVideoDeckLayout } from "./shuttlePlayerHost";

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

describe("shuttleVideoDeckLayout", () => {
  it("never drops a button: first the speeds become one, then the length goes, then the time leaves the row", () => {
    const lengths = ["3:41", "12:41", "1:45:10"];
    const row = (width: number, rotate = false, fontScale = 1) =>
      lengths
        .map((length) => shuttleVideoDeckLayout({ width, length, rotate, fontScale }))
        .map((layout) => (layout.pills ? "pills" : layout.time));
    // Embeds: a portrait one as narrow as the buttons, phone columns, and the mini player (378).
    expect(row(272)).toEqual(["seekLine", "seekLine", "seekLine"]);
    expect(row(340)).toEqual(["elapsed", "elapsed", "elapsed"]);
    expect(row(370)).toEqual(["full", "full", "elapsed"]);
    expect(row(378)).toEqual(["full", "full", "elapsed"]);
    expect(row(560)).toEqual(["pills", "full", "full"]);
    expect(row(620)).toEqual(["pills", "pills", "pills"]);
    // iPhones full screen, upright: 375, 402 and 440 pt less the margins, with Rotate.
    expect(row(359, true)).toEqual(["elapsed", "elapsed", "seekLine"]);
    expect(row(386, true)).toEqual(["full", "elapsed", "elapsed"]);
    expect(row(424, true)).toEqual(["full", "full", "elapsed"]);
    // Larger text takes the time's room, not the buttons'.
    expect(row(370, false, 1.35)).toEqual(["elapsed", "elapsed", "elapsed"]);
  });
});
