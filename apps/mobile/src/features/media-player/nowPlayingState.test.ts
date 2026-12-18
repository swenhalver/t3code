import { describe, expect, it } from "vite-plus/test";

import {
  nowPlayingAfterEngine,
  nowPlayingNamed,
  nowPlayingTitleAction,
  playerStart,
} from "./nowPlayingState";

interface Item {
  readonly key: string;
  readonly threadId: string | null;
  readonly messageId: string | null;
}
const film: Item = { key: "film", threadId: "shoot", messageId: "m1" };
const song: Item = { key: "song", threadId: "music", messageId: null };

describe("nowPlayingState", () => {
  it("keeps the file the player still holds until it has taken the one just loaded", () => {
    expect(nowPlayingAfterEngine(film, song, "film")).toBe(film);
    expect(nowPlayingAfterEngine(film, song, "song")).toBe(song);
  });

  it("drops the item once the player holds something else or nothing", () => {
    expect(nowPlayingAfterEngine(film, null, "song")).toBeNull();
    expect(nowPlayingAfterEngine(film, film, null)).toBeNull();
  });

  it("keeps the message it plays from when the same file is opened where none is known", () => {
    expect(nowPlayingNamed(film, { ...film, messageId: null }).messageId).toBe("m1");
    expect(nowPlayingNamed(film, { ...film, messageId: "m2" }).messageId).toBe("m2");
    expect(nowPlayingNamed(film, song)).toBe(song);
  });

  it("scrolls to the source in its own thread and opens the thread elsewhere", () => {
    expect(nowPlayingTitleAction(film, "shoot")).toBe("scroll");
    expect(nowPlayingTitleAction(film, "music")).toBe("open");
    expect(nowPlayingTitleAction(film, null)).toBe("open");
    expect(nowPlayingTitleAction({ ...film, threadId: null }, null)).toBe("fullscreen");
  });

  it("carries a playing file on without a gap, and starts a paused one only in the viewer", () => {
    expect(playerStart(null, "film", true)).toBe("load");
    expect(playerStart({ key: "song", playing: true }, "film", true)).toBe("load");
    expect(playerStart({ key: "film", playing: true }, "film", true)).toBe("keep");
    expect(playerStart({ key: "film", playing: false }, "film", true)).toBe("reload");
    expect(playerStart({ key: "film", playing: false }, "film", false)).toBe("keep");
  });
});
