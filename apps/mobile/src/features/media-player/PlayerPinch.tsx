import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { View, type ViewProps } from "react-native";

export interface PlayerPinchProps extends ViewProps {
  readonly active: boolean;
  /** Whether bringing two fingers together counts besides spreading them: the pill has nothing to close into. */
  readonly closes: boolean;
  readonly onPinched: (event: { readonly nativeEvent: { readonly spread: boolean } }) => void;
}

const native = requireOptionalNativeModule<{
  readonly ViewPrototypes?: { readonly T3NativeControls_PlayerPinch?: unknown };
}>("T3NativeControls");

/**
 * Around the floating player: its content follows a pinch on the main thread (T3PlayerPinchView). Native, because one
 * finger may land outside the player, where a gesture in this tree gets no touch. A build without it has no pinch.
 */
export const PlayerPinch: ComponentType<PlayerPinchProps> = native?.ViewPrototypes
  ?.T3NativeControls_PlayerPinch
  ? requireNativeView<PlayerPinchProps>("T3NativeControls", "PlayerPinch")
  : View;
