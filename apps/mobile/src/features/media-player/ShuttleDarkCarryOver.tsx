import Storage from "expo-sqlite/kv-store";
import { useState } from "react";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { readShuttleDark, saveShuttleDark } from "./shuttleDark";
import { SHUTTLE_DARK_PREFIX, SHUTTLE_PLAYER_ORIGIN } from "./shuttlePlayerHost";
import { carryOverShuttleSettings, SHUTTLE_SETTINGS_KEY } from "./shuttleSettings";

const DARK_DONE_KEY = "t3-shuttle-dark-carried-over";
const SETTINGS_DONE_KEY = "t3-shuttle-settings-carried-over";

// The player page stored "1" for Dark mode on (and removed the key for off) and its settings as JSON.
const READ_PAGE_STORAGE = `(function () {
  var on = [];
  var settings = null;
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key && key.indexOf(${JSON.stringify(SHUTTLE_DARK_PREFIX)}) === 0 && localStorage.getItem(key) === "1") on.push(key);
    }
    settings = localStorage.getItem(${JSON.stringify(SHUTTLE_SETTINGS_KEY)});
  } catch (e) {}
  window.ReactNativeWebView.postMessage(JSON.stringify({ dark: on, settings: settings }));
})();
true;`;

function done(key: string) {
  try {
    return Storage.getItemSync(key) !== null;
  } catch {
    return true;
  }
}

/**
 * The Shuttle player used to be a web page that kept Dark mode and its Skip length in the WebView's storage. Once per
 * install, a hidden page under the same origin reads them into the app's own store (never over values saved since).
 */
export function ShuttleDarkCarryOver() {
  const [pending, setPending] = useState(() => !done(DARK_DONE_KEY) || !done(SETTINGS_DONE_KEY));
  if (!pending) return null;
  const onMessage = (event: WebViewMessageEvent) => {
    let value: unknown = null;
    try {
      value = JSON.parse(event.nativeEvent.data);
    } catch {
      value = null;
    }
    const page =
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    if (!done(DARK_DONE_KEY) && Array.isArray(page.dark)) {
      for (const key of page.dark) {
        if (typeof key === "string" && readShuttleDark(key) === null) saveShuttleDark(key, true);
      }
    }
    if (!done(SETTINGS_DONE_KEY)) {
      carryOverShuttleSettings(typeof page.settings === "string" ? page.settings : null);
    }
    try {
      Storage.setItemSync(DARK_DONE_KEY, "1");
      Storage.setItemSync(SETTINGS_DONE_KEY, "1");
    } catch {
      // Runs again next launch; saved values are never overwritten.
    }
    setPending(false);
  };
  return (
    <WebView
      source={{ html: "<!doctype html><title></title>", baseUrl: SHUTTLE_PLAYER_ORIGIN }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => request.url === SHUTTLE_PLAYER_ORIGIN}
      injectedJavaScript={READ_PAGE_STORAGE}
      onMessage={onMessage}
      javaScriptEnabled
      domStorageEnabled
      pointerEvents="none"
      style={{ position: "absolute", width: 0, height: 0, opacity: 0 }}
    />
  );
}
