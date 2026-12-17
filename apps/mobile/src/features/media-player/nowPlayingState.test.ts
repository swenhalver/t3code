import { describe, expect, it } from "vite-plus/test";

import {
  nowPlayingAfterEngine,
  nowPlayingAfterStart,
  nowPlayingTitleAction,
} from "./nowPlayingState";

const film = { key: "film", threadId: "shoot" };
const song = { key: "song", threadId: "music" };

describe("nowPlayingState", () => {
  it("shows what a thread's player starts, in its own thread too, while the player holds it", () => {
    expect(nowPlayingAfterStart(null, film, "film")).toBe(film);
    expect(nowPlayingAfterStart(film, song, "song")).toBe(song);
    // A start the player has already moved on from changes nothing.
    expect(nowPlayingAfterStart(film, song, "film")).toBe(film);
  });

  it("keeps the item while it is paused and drops it once the player holds something else or nothing", () => {
    expect(nowPlayingAfterEngine(film, "film")).toBe(film);
    expect(nowPlayingAfterEngine(film, "song")).toBeNull();
    expect(nowPlayingAfterEngine(film, null)).toBeNull();
    expect(nowPlayingAfterEngine(null, "film")).toBeNull();
  });

  it("scrolls to the source in its own thread and opens the thread elsewhere", () => {
    expect(nowPlayingTitleAction(film, "shoot")).toBe("scroll");
    expect(nowPlayingTitleAction(film, "music")).toBe("open");
    expect(nowPlayingTitleAction(film, null)).toBe("open");
  });
});
