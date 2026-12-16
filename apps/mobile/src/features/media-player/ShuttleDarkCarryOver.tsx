import Storage from "expo-sqlite/kv-store";
import { useState } from "react";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { readShuttleDark, saveShuttleDark } from "./shuttleDark";
import { SHUTTLE_DARK_PREFIX, SHUTTLE_PLAYER_ORIGIN } from "./shuttlePlayerHost";

const DONE_KEY = "t3-shuttle-dark-carried-over";

// The player page stores "1" for Dark mode on and removes the key for off.
const READ_PAGE_DARK = `(function () {
  var on = [];
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key && key.indexOf(${JSON.stringify(SHUTTLE_DARK_PREFIX)}) === 0 && localStorage.getItem(key) === "1") on.push(key);
    }
  } catch (e) {}
  window.ReactNativeWebView.postMessage(JSON.stringify(on));
})();
true;`;

function carriedOver() {
  try {
    return Storage.getItemSync(DONE_KEY) !== null;
  } catch {
    return true;
  }
}

/**
 * Builds before the app kept Dark mode itself stored it only in the player WebView's storage, so its video thumbnails
 * stayed light until a player opened. Once per install, a hidden page reads those values into the app's store.
 */
export function ShuttleDarkCarryOver() {
  const [done, setDone] = useState(carriedOver);
  if (done) return null;
  const onMessage = (event: WebViewMessageEvent) => {
    let keys: unknown = [];
    try {
      keys = JSON.parse(event.nativeEvent.data);
    } catch {
      keys = [];
    }
    if (Array.isArray(keys)) {
      for (const key of keys) {
        if (typeof key === "string" && readShuttleDark(key) === null) saveShuttleDark(key, true);
      }
    }
    try {
      Storage.setItemSync(DONE_KEY, "1");
    } catch {
      // Runs again next launch; saved values are never overwritten.
    }
    setDone(true);
  };
  return (
    <WebView
      source={{ html: "<!doctype html><title></title>", baseUrl: SHUTTLE_PLAYER_ORIGIN }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => request.url === SHUTTLE_PLAYER_ORIGIN}
      injectedJavaScript={READ_PAGE_DARK}
      onMessage={onMessage}
      javaScriptEnabled
      domStorageEnabled
      pointerEvents="none"
      style={{ position: "absolute", width: 0, height: 0, opacity: 0 }}
    />
  );
}
