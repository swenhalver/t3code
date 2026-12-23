import { describe, expect, it } from "vite-plus/test";

import {
  shuttleCenterRowFit,
  shuttleDarkScope,
  shuttleUprightPicture,
  shuttleVideoCardLeast,
  shuttleVideoDeckLayout,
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

describe("shuttleVideoDeckLayout", () => {
  it("never drops a button: first the speeds become one, then the length goes, then the time leaves the row", () => {
    const lengths = ["3:41", "12:41", "1:45:10"];
    const row = (width: number, rotate = false, fontScale = 1) =>
      lengths
        .map((length) => shuttleVideoDeckLayout({ width, length, rotate, fontScale }))
        .map((layout) => (layout.pills ? "pills" : layout.time));
    // Embeds: the narrowest (a portrait video), phone columns, and the mini player (378).
    expect(shuttleVideoCardLeast(1)).toBe(272);
    expect(row(272)).toEqual(["seekLine", "seekLine", "seekLine"]);
    expect(row(308)).toEqual(["seekLine", "seekLine", "seekLine"]);
    expect(row(340)).toEqual(["seekLine", "seekLine", "seekLine"]);
    expect(row(370)).toEqual(["elapsed", "elapsed", "elapsed"]);
    expect(row(378)).toEqual(["elapsed", "elapsed", "elapsed"]);
    expect(row(560)).toEqual(["full", "full", "full"]);
    expect(row(620)).toEqual(["pills", "pills", "full"]);
    // iPhones full screen, upright: 375, 402 and 440 pt less the margins, with Rotate.
    expect(row(359, true)).toEqual(["seekLine", "seekLine", "seekLine"]);
    expect(row(386, true)).toEqual(["elapsed", "seekLine", "seekLine"]);
    expect(row(424, true)).toEqual(["full", "elapsed", "elapsed"]);
    // Larger text takes the time's room, not the buttons'.
    expect(row(370, false, 1.35)).toEqual(["elapsed", "seekLine", "seekLine"]);
  });
});

describe("shuttleCenterRowFit", () => {
  const wide = (fit: ReturnType<typeof shuttleCenterRowFit>) =>
    2 * fit.skip + fit.play + 2 * fit.gap;

  it("is full size on ordinary pictures and shrinks to stay on a narrow one", () => {
    const full = { play: 64, skip: 52, gap: 28, glyph: 28 };
    expect(shuttleCenterRowFit({ width: 370, height: 208, aspect: 16 / 9 })).toEqual(full);
    expect(shuttleCenterRowFit({ width: 370, height: 208, aspect: null })).toEqual(full);
    // A phone's screen recording in the chat, then sideways in full screen: never under 44 pt for that.
    for (const area of [
      { width: 272, height: 480 },
      { width: 874, height: 402 },
    ]) {
      const fit = shuttleCenterRowFit({ ...area, aspect: 9 / 19.5 });
      expect(wide(fit)).toBeLessThanOrEqual(area.height * (9 / 19.5));
      expect(Math.min(fit.play, fit.skip)).toBeGreaterThanOrEqual(44);
    }
    expect(shuttleCenterRowFit({ width: 874, height: 402, aspect: 0.1 }).skip).toBe(44);
  });

  it("never overflows an area too small for 44 pt buttons", () => {
    expect(wide(shuttleCenterRowFit({ width: 100, height: 300, aspect: 1 / 3 }))).toBeLessThan(101);
    expect(shuttleCenterRowFit({ width: 370, height: 30, aspect: 12 }).play).toBeLessThanOrEqual(
      30,
    );
  });
});

describe("shuttleUprightPicture", () => {
  const phone = { screen: { width: 402, height: 874 }, top: 118, bottom: 34, side: 8 };

  it("centres the picture with its deck, and gives a tall one the room that is left", () => {
    expect(shuttleUprightPicture({ ...phone, deckHeight: 82, aspect: 2 })).toEqual({
      left: 8,
      top: 342,
      width: 386,
      height: 193,
    });
    expect(shuttleUprightPicture({ ...phone, deckHeight: 82, aspect: 9 / 19.5 })).toEqual({
      left: 8,
      top: 118,
      width: 386,
      height: 640,
    });
  });
});
