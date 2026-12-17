import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/** A playing film the app may have to carry off screen: its URL (through the media cache) and where it was when. */
export interface ShuttleCarrierFilm {
  readonly url: string;
  readonly title: string;
  readonly t: number;
  readonly rate: number;
  /** When `t` was read, in ms since 1970 (the page's Date.now()). */
  readonly at: number;
  readonly duration: number;
  readonly skip: number;
}

export interface ShuttleCarrierState {
  readonly id: string;
  readonly phase: "idle" | "warming" | "live" | "returning";
  readonly t: number;
  readonly rate: number;
  readonly playing: boolean;
  readonly at: number;
}

export type ShuttleCarrierEvent =
  | ({ readonly type: "warm" | "live" | "returning" | "state" } & ShuttleCarrierState)
  | { readonly type: "failed"; readonly id: string };

interface CarrierModule {
  shuttleCarrierStandby?(id: string, film: ShuttleCarrierFilm | null): Promise<void>;
  shuttleCarrierState?(id: string): Promise<ShuttleCarrierState | null>;
  shuttleCarrierStop?(id: string, fade: boolean): Promise<void>;
  addListener?(
    event: "shuttleCarrier",
    listener: (event: ShuttleCarrierEvent) => void,
  ): { remove(): void };
}

const native =
  Platform.OS === "ios" ? requireOptionalNativeModule<CarrierModule>("T3NativeControls") : null;

/**
 * iOS: a film's sound plays on in the app's own AVPlayer while the app is off screen (WebKit pauses a video with sound
 * there), handed over and back without a gap. See T3ShuttleCarrier.swift.
 */
export const shuttleCarrierSupported =
  typeof native?.shuttleCarrierStandby === "function" && typeof native.addListener === "function";

export function shuttleCarrierStandby(id: string, film: ShuttleCarrierFilm | null) {
  void native?.shuttleCarrierStandby?.(id, film)?.catch(() => {});
}

export async function shuttleCarrierState(id: string): Promise<ShuttleCarrierState | null> {
  try {
    return (await native?.shuttleCarrierState?.(id)) ?? null;
  } catch {
    return null;
  }
}

export function shuttleCarrierStop(id: string, fade: boolean) {
  void native?.shuttleCarrierStop?.(id, fade)?.catch(() => {});
}

export function subscribeShuttleCarrier(listener: (event: ShuttleCarrierEvent) => void) {
  const subscription = native?.addListener?.("shuttleCarrier", listener);
  return () => subscription?.remove();
}
