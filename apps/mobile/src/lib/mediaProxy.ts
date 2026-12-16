import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

interface MediaProxyControls {
  readonly mediaProxyUrl?: (key: string, url: string) => string | null;
  readonly mediaProxyPrefetch?: (key: string, url: string, bytes: number) => void;
  readonly mediaProxyCancelPrefetch?: (key: string) => void;
}

const controls =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<MediaProxyControls>("T3NativeControls")
    : null;

/** The start of a file fetched before it is played: about the first 10–15 s of a typical phone or screen video. */
const PREFETCH_BYTES = 4 * 1024 * 1024;

/**
 * iOS: the URL the player's WebView streams `url` through, a loopback cache that reads well ahead of the playhead (see
 * T3MediaProxy.swift). The same key always maps to the same local URL, so a re-signed `url` keeps what was fetched.
 * Elsewhere, or if the cache cannot start, the file's own URL.
 */
export function mediaPlaybackUrl(key: string, url: string): string {
  try {
    return controls?.mediaProxyUrl?.(key, url) ?? url;
  } catch {
    return url;
  }
}

/** Quietly loads the start of a file that is on screen, so pressing play starts at once. */
export function prefetchMedia(key: string, url: string) {
  try {
    controls?.mediaProxyPrefetch?.(key, url, PREFETCH_BYTES);
  } catch {}
}

export function cancelMediaPrefetch(key: string) {
  try {
    controls?.mediaProxyCancelPrefetch?.(key);
  } catch {}
}
