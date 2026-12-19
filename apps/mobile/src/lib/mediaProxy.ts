import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { mediaStreamKey } from "../features/media-player/shuttleMediaIdentity";

interface MediaProxyControls {
  readonly mediaProxyUrl?: (key: string, url: string) => string | null;
  readonly mediaProxyPrefetch?: (key: string, url: string, bytes: number) => void;
  readonly mediaProxyCancelPrefetch?: (key: string) => void;
  readonly mediaProxyRenewed?: (key: string, url: string) => void;
  readonly shuttleReplace?: (playerKey: string, url: string) => Promise<void>;
  readonly addListener?: (
    name: "mediaProxyRenew",
    listener: (event: { readonly key: string }) => void,
  ) => unknown;
  readonly shuttleLoad?: unknown;
}

const controls =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<MediaProxyControls>("T3NativeControls")
    : null;

/** iOS: the cache also serves files on this device, so they stream to the Shuttle player like remote ones. */
export const servesLocalMedia = typeof controls?.mediaProxyUrl === "function";

/** The start of a file fetched before it is played: about the first 10–15 s of a typical phone or screen video. */
const PREFETCH_BYTES = 4 * 1024 * 1024;

/**
 * iOS: the URL the Shuttle player streams `url` through, a loopback cache that reads well ahead of the playhead (see
 * T3MediaProxy.swift). The same file always maps to the same local URL, so a re-signed `url` keeps what was fetched.
 * Elsewhere, or if the cache cannot start, the file's own URL.
 */
export function mediaPlaybackUrl(uri: string): string {
  const url = uri.replace(/#.*$/, "");
  try {
    return controls?.mediaProxyUrl?.(mediaStreamKey(url), url) ?? url;
  } catch {
    return url;
  }
}

interface Renewal {
  readonly playerKey: string;
  readonly resolve: () => Promise<string | null>;
}

const renewals = new Map<string, Renewal>();

/**
 * How to mint a fresh URL for the file at `uri`, which the player `playerKey` plays. The cache asks once its signed URL
 * expired or its route is gone, maybe long after the player that opened the file left the screen.
 */
export function rememberMediaRenewal(uri: string, renewal: Renewal) {
  renewals.set(mediaStreamKey(uri), renewal);
}

/** A fresh URL for the file at `uri`; null if none can be had now. */
export async function renewMediaUrl(uri: string): Promise<string | null> {
  return (
    (await renewals
      .get(mediaStreamKey(uri))
      ?.resolve()
      .catch(() => null)) ?? null
  );
}

controls?.addListener?.("mediaProxyRenew", ({ key }) => {
  const renewal = renewals.get(key);
  if (renewal === undefined) return;
  void renewal.resolve().then(
    (uri) => {
      if (uri === null) return;
      const url = uri.replace(/#.*$/, "");
      if (mediaStreamKey(url) === key) {
        controls.mediaProxyRenewed?.(key, url);
        return;
      }
      // The file was replaced since: the player goes on with the new one.
      rememberMediaRenewal(url, renewal);
      void controls.shuttleReplace?.(renewal.playerKey, mediaPlaybackUrl(url)).catch(() => {});
    },
    () => {},
  );
});

/** The Shuttle player is the app's native player on iOS; elsewhere media plays in the platform's own players. */
const shuttleAvailable = typeof controls?.shuttleLoad === "function";

/** Whether the Shuttle player can play `uri`: http(s) files, and files on this device where the cache serves them. */
export function isShuttlePlayableUri(uri: string | null | undefined): uri is string {
  if (typeof uri !== "string" || !shuttleAvailable) return false;
  if (/^https?:\/\//i.test(uri)) return true;
  return servesLocalMedia && /^file:\/\//i.test(uri);
}

/** Quietly loads the start of a file that is on screen, so pressing play starts at once. */
export function prefetchMedia(uri: string) {
  const url = uri.replace(/#.*$/, "");
  try {
    controls?.mediaProxyPrefetch?.(mediaStreamKey(url), url, PREFETCH_BYTES);
  } catch {}
}

export function cancelMediaPrefetch(uri: string) {
  try {
    controls?.mediaProxyCancelPrefetch?.(mediaStreamKey(uri));
  } catch {}
}
