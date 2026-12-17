import { describe, expect, it } from "vite-plus/test";

import { createShuttlePositionStore } from "./shuttlePositionStore";

const FILE = "file:/media/clip.mp4";

describe("shuttle positions", () => {
  it("closing the player keeps where it was, so the next play resumes there", () => {
    const store = createShuttlePositionStore(() => "session");
    store.keep(FILE, 41, 120);
    store.close(FILE, 42.5, 120);
    expect(store.saved(FILE, 120)).toBe(42.5);
  });

  it("starts over after closing near the start or at the end", () => {
    const store = createShuttlePositionStore(() => "session");
    store.keep(FILE, 60, 120);
    store.close(FILE, 1, 120);
    expect(store.saved(FILE)).toBeNull();
    store.keep(FILE, 60, 120);
    store.close(FILE, 118, 120);
    expect(store.saved(FILE)).toBeNull();
  });

  it("ignores positions from another app session and from a different file length", () => {
    let session = "one";
    const store = createShuttlePositionStore(() => session);
    store.close(FILE, 42, 120);
    expect(store.saved(FILE, 90)).toBeNull();
    session = "two";
    expect(store.saved(FILE, 120)).toBeNull();
  });
});
