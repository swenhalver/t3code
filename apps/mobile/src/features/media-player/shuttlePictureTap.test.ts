import { describe, expect, it } from "vite-plus/test";

import { pictureTap, type PictureTap } from "./shuttlePictureTap";

/** Plays taps in order on a player that starts playing with its controls showing. */
function play(fullscreen: boolean, taps: ReadonlyArray<{ at: number; x: number }>) {
  const state = { playing: true, controls: true, skipped: 0 };
  let last: PictureTap | null = null;
  for (const { at, x } of taps) {
    const tap = pictureTap({ fullscreen, fraction: x, now: at, last });
    last = tap.last;
    if (tap.toggle === "controls") state.controls = !state.controls;
    else state.playing = !state.playing;
    state.skipped += tap.skip;
  }
  return state;
}

describe("taps on the picture", () => {
  it("hides then shows the controls in full screen and never touches playback", () => {
    for (const x of [0.1, 0.5, 0.9]) {
      expect(play(true, [{ at: 0, x }])).toEqual({ playing: true, controls: false, skipped: 0 });
      expect(
        play(true, [
          { at: 0, x },
          { at: 1000, x },
        ]),
      ).toEqual({ playing: true, controls: true, skipped: 0 });
    }
  });

  it("plays or pauses inline and leaves the controls alone", () => {
    expect(play(false, [{ at: 0, x: 0.5 }])).toEqual({
      playing: false,
      controls: true,
      skipped: 0,
    });
  });

  it("jumps on a double-tap at either side, with controls and playback as they were", () => {
    for (const fullscreen of [true, false]) {
      for (const [x, skipped] of [
        [0.1, -1],
        [0.9, 1],
      ] as const) {
        expect(
          play(fullscreen, [
            { at: 0, x },
            { at: 300, x },
          ]),
        ).toEqual({ playing: true, controls: true, skipped });
      }
    }
  });

  it("does not jump for a slow second tap, the middle, or opposite sides", () => {
    for (const [first, second, gap] of [
      [0.9, 0.9, 351],
      [0.5, 0.5, 100],
      [0.1, 0.9, 100],
    ] as const) {
      expect(
        play(true, [
          { at: 0, x: first },
          { at: gap, x: second },
        ]).skipped,
      ).toBe(0);
    }
  });
});
