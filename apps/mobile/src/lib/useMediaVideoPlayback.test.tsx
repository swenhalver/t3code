import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { AppStateStatus } from "react-native";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";

const mocks = vi.hoisted(() => ({
  focused: true,
  appState: "active" as AppStateStatus,
  appStateListeners: new Set<(state: AppStateStatus) => void>(),
  players: [] as ReturnType<typeof createPlayer>[],
  refresh: vi.fn<() => Promise<string | null>>(),
  replace: vi.fn<() => Promise<void>>(),
  thumbnail: vi.fn<(key: string, source: unknown, signal: AbortSignal) => Promise<null>>(),
  webviews: [] as { html: string; injected: string[] }[],
  assetUrl: "",
}));
vi.mock("@react-navigation/native", async () => {
  const { createContext } = await import("react");
  return {
    useIsFocused: () => mocks.focused,
    NavigationContext: createContext({
      isFocused: () => mocks.focused,
      addListener: () => () => {},
    }),
  };
});
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: { absoluteFill: {} },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  AppState: {
    get currentState() {
      return mocks.appState;
    },
    addEventListener: (_event: string, listener: (state: AppStateStatus) => void) => {
      mocks.appStateListeners.add(listener);
      return { remove: () => mocks.appStateListeners.delete(listener) };
    },
  },
}));
vi.mock("expo", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    requireOptionalNativeModule: () => null,
    useEvent: (player: ReturnType<typeof createPlayer>, event: string, initial: unknown) => {
      const playing = useSyncExternalStore(player.subscribe, () => player.playing);
      return event === "playingChange" ? { isPlaying: playing } : initial;
    },
  };
});
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("expo-video", async () => {
  const { useState } = await import("react");
  return {
    useVideoPlayer: (
      _source: unknown,
      initialize: (player: ReturnType<typeof createPlayer>) => void,
    ) =>
      useState(() => {
        const player = createPlayer();
        initialize(player);
        mocks.players.push(player);
        return player;
      })[0],
    VideoView: (props: { onFullscreenEnter: () => void; onFullscreenExit: () => void }) => (
      <div aria-label="Video">
        <button aria-label="Enter fullscreen" onClick={props.onFullscreenEnter} />
        <button aria-label="Exit fullscreen" onClick={props.onFullscreenExit} />
      </div>
    ),
  };
});
vi.mock("expo-audio", () => ({
  AudioModule: { setAudioSessionOwner: vi.fn() },
  setAudioModeAsync: vi.fn().mockResolvedValue(undefined),
  setIsAudioActiveAsync: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-device", () => ({ isDevice: true }));
vi.mock("./useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../components/MediaPreviewHeader", () => ({ MediaPreviewHeader: () => null }));
vi.mock("expo-sqlite/kv-store", () => {
  const store = new Map<string, string>();
  return {
    default: {
      getItemSync: (key: string) => store.get(key) ?? null,
      setItemSync: (key: string, value: string) => void store.set(key, value),
    },
  };
});
vi.mock("react-native-webview", async () => {
  const { useImperativeHandle, useState } = await import("react");
  return {
    WebView: (props: {
      ref?: React.Ref<unknown>;
      source: { html: string };
      onMessage: (event: { nativeEvent: { data: string } }) => void;
    }) => {
      const [view] = useState(() => {
        const created = { html: props.source.html, injected: [] as string[] };
        mocks.webviews.push(created);
        return created;
      });
      useImperativeHandle(props.ref, () => ({
        injectJavaScript: (code: string) => view.injected.push(code),
      }));
      return (
        <button
          aria-label="Shuttle page reports playing"
          onClick={() =>
            props.onMessage({ nativeEvent: { data: '{"type":"playback","playing":true}' } })
          }
        />
      );
    },
  };
});
vi.mock("../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../components/MediaActionsMenu", () => ({
  MediaActionsMenu: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../components/ui/NativePresentation", () => ({
  PresentationSource: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../state/mediaActions", () => ({
  useMediaActions: () => ({ actions: [], sharing: false }),
}));
vi.mock("../state/assets", () => ({
  useAssetUrlState: () => ({ _tag: "Success", url: mocks.assetUrl }),
  useRefreshAssetUrl: () => mocks.refresh,
}));
vi.mock("./localAttachmentPreview", () => ({ loadLocalAttachmentPreview: vi.fn() }));
vi.mock("./videoThumbnails", () => ({
  cachedVideoThumbnail: () => null,
  loadVideoThumbnail: mocks.thumbnail,
}));
vi.mock("../components/ui/FilePreviewGallery", () => ({
  useFilePreviewGallery: () => (value: unknown) => value,
}));
vi.mock("../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../components/ui/VideoPreviewModal", () => ({ VideoPreviewModal: () => null }));
vi.mock("../features/threads/ThreadMarkdownImage", () => ({ ThreadMarkdownImageView: () => null }));

import {
  ThreadMarkdownVideo,
  ThreadMediaVisibleContext,
} from "../features/threads/ThreadMarkdownVideo";
import {
  PullRequestMedia,
  PullRequestMediaContext,
  PullRequestMediaVisibleContext,
} from "../features/pull-requests/PullRequestMedia";
import { MediaVideoPlayer } from "../components/MediaVideoPlayer";

function createPlayer() {
  let playing = false;
  const listeners = new Set<() => void>();
  const playingListeners = new Set<(event: { isPlaying: boolean }) => void>();
  const setPlaying = (next: boolean) => {
    playing = next;
    for (const listener of listeners) listener();
    for (const listener of playingListeners) listener({ isPlaying: next });
  };
  return {
    currentTime: 0,
    status: "readyToPlay",
    get playing() {
      return playing;
    },
    play: vi.fn(() => setPlaying(true)),
    pause: vi.fn(() => setPlaying(false)),
    replaceAsync: vi.fn(() => mocks.replace()),
    addListener(event: string, listener: (event: { isPlaying: boolean }) => void) {
      if (event === "playingChange") playingListeners.add(listener);
      return { remove: () => playingListeners.delete(listener) };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// The native player is the fallback for files the WebView player cannot fetch (a local draft).
const LOCAL_CLIP = "file:///drafts/clip.mp4";

function setup(kind: "thread" | "PR" | "files", compact = false, playbackUrl = LOCAL_CLIP) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.focused = true;
  mocks.appState = "active";
  mocks.players = [];
  mocks.appStateListeners.clear();
  mocks.refresh.mockReset().mockResolvedValue(playbackUrl);
  mocks.webviews = [];
  mocks.assetUrl = playbackUrl;
  mocks.replace.mockReset().mockResolvedValue();
  mocks.thumbnail.mockReset().mockResolvedValue(null);
  const container = document.createElement("div");
  const root = createRoot(container);
  // Configured like the app's registry: the React default keeps unmounted atoms for 400ms,
  // which would hold thumbnail loads open across renders and tests.
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("test");
  return {
    container,
    render(visible = true) {
      if (kind === "files") mocks.focused = visible;
      act(() =>
        root.render(
          <RegistryContext.Provider value={registry}>
            {kind === "files" ? (
              <MediaVideoPlayer
                name="clip.mp4"
                thumbnailKey="workspace-video:test"
                uri={playbackUrl}
                fitToVideo
                visible={visible}
                resolvePlaybackUri={mocks.refresh}
              />
            ) : kind === "thread" ? (
              <ThreadMediaVisibleContext value={visible}>
                <ThreadMarkdownVideo
                  source={{
                    type: "media",
                    name: "clip.mp4",
                    mimeType: "video/mp4",
                    environmentId,
                    resource: {
                      _tag: "github-media",
                      cwd: "/project",
                      url: "https://github.com/user-attachments/assets/video",
                    },
                  }}
                />
              </ThreadMediaVisibleContext>
            ) : (
              <PullRequestMediaContext value={{ environmentId, cwd: "/project" }}>
                <PullRequestMediaVisibleContext value={visible}>
                  <PullRequestMedia
                    url="https://github.com/user-attachments/assets/video"
                    kind="video"
                    compact={compact}
                  />
                </PullRequestMediaVisibleContext>
              </PullRequestMediaContext>
            )}
          </RegistryContext.Provider>,
        ),
      );
    },
    async open() {
      const button = container.querySelector("button");
      expect(button).not.toBeNull();
      await act(async () => button!.click());
      expect(mocks.players).toHaveLength(1);
      return mocks.players[0]!;
    },
    fullscreen(open: boolean) {
      const button = container.querySelector<HTMLButtonElement>(
        `[aria-label="${open ? "Enter" : "Exit"} fullscreen"]`,
      );
      expect(button).not.toBeNull();
      act(() => button!.click());
    },
    appState(state: AppStateStatus) {
      mocks.appState = state;
      act(() => {
        for (const listener of mocks.appStateListeners) listener(state);
      });
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

it.each(["thread"] as const)(
  "retains the %s player and position while hidden and requires deliberate resume",
  async (kind) => {
    using screen = setup(kind);
    screen.render();
    const player = await screen.open();
    expect(player.playing).toBe(true);
    player.currentTime = 37;
    screen.render(false);
    expect(player.playing).toBe(false);
    screen.render(true);
    expect(mocks.players).toEqual([player]);
    expect(player.replaceAsync).toHaveBeenCalledTimes(1);
    expect(player.currentTime).toBe(37);
    expect(player.playing).toBe(false);
  },
);

it("pauses on screen blur and app inactivity without resuming on return", async () => {
  using screen = setup("thread");
  screen.render();
  const player = await screen.open();
  for (const reason of ["blur", "inactive", "background"] as const) {
    act(() => player.play());
    player.currentTime = 37;
    if (reason === "blur") {
      mocks.focused = false;
      screen.render();
    } else screen.appState(reason);
    expect(player.playing, reason).toBe(false);
    mocks.focused = true;
    screen.appState("active");
    screen.render();
    expect(player.playing, reason).toBe(false);
    expect(player.currentTime).toBe(37);
  }
  expect(player.replaceAsync).toHaveBeenCalledTimes(1);
});

it("plays a server video in the Shuttle player that keeps playing off screen and in the background but pauses on blur", async () => {
  using screen = setup("thread", false, "https://media.example/clip.mp4");
  screen.render();
  const button = screen.container.querySelector("button");
  await act(async () => button!.click());
  expect(mocks.players).toHaveLength(0);
  expect(mocks.webviews).toHaveLength(1);
  const view = mocks.webviews[0]!;
  expect(view.html).toContain("https://media.example/clip.mp4");
  const pauses = () => view.injected.filter((code) => code.includes(".pause(")).length;
  act(() =>
    screen.container
      .querySelector<HTMLButtonElement>('[aria-label="Shuttle page reports playing"]')!
      .click(),
  );
  screen.render(false);
  screen.appState("background");
  screen.appState("active");
  expect(pauses()).toBe(0);
  screen.render(true);
  mocks.focused = false;
  screen.render();
  expect(pauses()).toBe(1);
  expect(mocks.webviews).toEqual([view]);
  expect(view.injected.some((code) => code.includes(".play("))).toBe(false);
});
