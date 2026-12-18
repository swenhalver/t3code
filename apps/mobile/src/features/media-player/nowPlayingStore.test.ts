import { describe, expect, it } from "vite-plus/test";

import { createNowPlayingStore, viewerExits } from "./nowPlayingStore";

const file = (key: string, messageId: string | null = null) => ({
  key,
  threadId: "shoot",
  messageId,
});

/** A player that takes a load, plays on until told otherwise and keeps the place of a file it closes. */
function setup() {
  const listeners = new Set<() => void>();
  let held: { key: string; t: number; playing: boolean } | null = null;
  const saved = new Map<string, number>();
  const report = () => {
    for (const listener of listeners) listener();
  };
  const store = createNowPlayingStore<ReturnType<typeof file>>({
    currentKey: () => held?.key ?? null,
    close: (key) => {
      if (held?.key !== key) return;
      saved.set(key, held.t);
      held = null;
      report();
    },
    subscribe: (listener) => listeners.add(listener),
  });
  let viewerOpen = false;
  const play = (next: ReturnType<typeof file>) => {
    store.name(next);
    held = { key: next.key, t: saved.get(next.key) ?? 0, playing: true };
    report();
  };
  return {
    store,
    play,
    held: () => held,
    advance: (seconds: number) => {
      if (held?.playing) held.t += seconds;
      report();
    },
    pause: () => {
      if (held) held.playing = false;
      report();
    },
    viewerOpen: () => viewerOpen,
    openViewer: (key: string) => {
      viewerOpen = true;
      return viewerExits({
        key,
        closePlayer: store.close,
        onExit: () => {
          viewerOpen = false;
        },
      });
    },
  };
}

// A link opens the viewer, which loads the file itself; an embedded player has loaded it before its viewer opens.
const openings = {
  linked: (player: ReturnType<typeof setup>) => {
    const viewer = player.openViewer("film");
    player.play(file("film"));
    return viewer;
  },
  embedded: (player: ReturnType<typeof setup>) => {
    player.play(file("film", "m1"));
    return player.openViewer("film");
  },
};

describe.each(Object.entries(openings))("full-screen viewer of %s media", (_, open) => {
  it("plays on in the now-playing bar once minimized", () => {
    const player = setup();
    const viewer = open(player);
    player.advance(40);
    viewer.minimize();
    player.advance(2);
    expect(player.viewerOpen()).toBe(false);
    expect(player.store.item()?.key).toBe("film");
    expect(player.held()).toEqual({ key: "film", t: 42, playing: true });
  });

  it("stays paused in the now-playing bar once minimized while paused", () => {
    const player = setup();
    const viewer = open(player);
    player.pause();
    viewer.minimize();
    expect(player.store.item()?.key).toBe("film");
    expect(player.held()?.playing).toBe(false);
  });

  it("stops without a bar on ×, and resumes at the same place next time", () => {
    const player = setup();
    const viewer = open(player);
    player.advance(42);
    viewer.close();
    player.advance(1);
    expect(player.viewerOpen()).toBe(false);
    expect(player.held()).toBeNull();
    expect(player.store.item()).toBeNull();
    player.play(file("film"));
    expect(player.held()?.t).toBe(42);
    expect(player.store.item()?.key).toBe("film");
  });
});

it("× on a viewer whose file never loaded leaves what is playing alone", () => {
  const player = setup();
  player.play(file("song"));
  player.openViewer("film").close();
  expect(player.held()?.key).toBe("song");
  expect(player.store.item()?.key).toBe("song");
});
