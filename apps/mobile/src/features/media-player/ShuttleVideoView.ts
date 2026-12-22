import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

import { shuttleEngineSupported } from "./shuttleEngine";

export interface ShuttleVideoHandle {
  /** Copies the frame shown to the clipboard, at the video's full size; false while there is none yet. */
  copyFrame(): Promise<boolean>;
}

export interface ShuttleVideoProps extends ViewProps {
  readonly ref?: Ref<ShuttleVideoHandle>;
  readonly playerKey: string;
  /** The file, for a still while the engine plays something else. Empty: no still. */
  readonly source: string;
  readonly posterTime: number;
  readonly inverted: boolean;
  /** Crops the picture to fill the view instead of fitting it. */
  readonly fill?: boolean;
  readonly onMetadata?: (event: {
    readonly nativeEvent: {
      readonly width: number;
      readonly height: number;
      readonly duration: number;
    };
  }) => void;
}

/** The engine's picture for `playerKey` while it plays it, else a still of the file (T3ShuttleVideoView). */
export const ShuttleVideo = shuttleEngineSupported
  ? requireNativeView<ShuttleVideoProps>("T3NativeControls", "ShuttleVideo")
  : null;
