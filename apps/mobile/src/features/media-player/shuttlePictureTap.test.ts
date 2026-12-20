import { describe, expect, it } from "vite-plus/test";

import { pictureTap, type PictureTap } from "./shuttlePictureTap";

type Player = "inline unstarted" | "started" | "zoomed";

/** Plays taps in order on a player with its controls showing. */
function play(player: Player, taps: ReadonlyArray<{ at: number; x: number }>) {
  const state = { started: player !== "inline unstarted", controls: true, skipped: 0 };
  let last: PictureTap | null = null;
  for (const { at, x } of taps) {
    const tap = pictureTap({
      startable: !state.started,
      zoomed: player === "zoomed",
      fraction: x,
      now: at,
      last,
    });
    last = tap.last;
    if (tap.action === "start") state.started = true;
    if (tap.action === "controls") state.controls = !state.controls;
    state.skipped += tap.skip;
  }
  return state;
}

describe("taps on the picture", () => {
  it("hides then shows the controls of a started video, wherever it lands", () => {
    for (const x of [0.1, 0.5, 0.9]) {
      expect(play("started", [{ at: 0, x }])).toEqual({
        started: true,
        controls: false,
        skipped: 0,
      });
      expect(
        play("started", [
          { at: 0, x },
          { at: 1000, x },
        ]),
      ).toEqual({ started: true, controls: true, skipped: 0 });
    }
  });

  it("starts an inline video that has not been played, then only toggles its controls", () => {
    expect(play("inline unstarted", [{ at: 0, x: 0.5 }])).toEqual({
      started: true,
      controls: true,
      skipped: 0,
    });
    expect(
      play("inline unstarted", [
        { at: 0, x: 0.5 },
        { at: 1000, x: 0.5 },
      ]),
    ).toEqual({ started: true, controls: false, skipped: 0 });
  });

  it("jumps on a double-tap at either side and leaves the controls as they were", () => {
    for (const player of ["started", "inline unstarted"] as const) {
      for (const [x, skipped] of [
        [0.1, -1],
        [0.9, 1],
      ] as const) {
        expect(
          play(player, [
            { at: 0, x },
            { at: 300, x },
          ]),
        ).toEqual({ started: true, controls: true, skipped });
      }
    }
  });

  it("only jumps while zoomed in: one tap does nothing, not even start the video", () => {
    const untouched = { started: true, controls: true, skipped: 0 };
    expect(play("zoomed", [{ at: 0, x: 0.1 }])).toEqual(untouched);
    expect(
      play("zoomed", [
        { at: 0, x: 0.9 },
        { at: 300, x: 0.9 },
      ]),
    ).toEqual({ ...untouched, skipped: 1 });
    expect(
      pictureTap({ startable: true, zoomed: true, fraction: 0.5, now: 0, last: null }).action,
    ).toBeNull();
  });

  it("does not jump for a slow second tap, the middle, or opposite sides", () => {
    for (const [first, second, gap] of [
      [0.9, 0.9, 351],
      [0.5, 0.5, 100],
      [0.1, 0.9, 100],
    ] as const) {
      expect(
        play("started", [
          { at: 0, x: first },
          { at: gap, x: second },
        ]).skipped,
      ).toBe(0);
    }
  });
});
