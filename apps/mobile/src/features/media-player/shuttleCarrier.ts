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
  /** A page that played the film waits to take it back when the app returns. */
  readonly away: boolean;
  readonly t: number;
  readonly rate: number;
  readonly playing: boolean;
  /** When t was read (ms since 1970). */
  readonly at: number;
  readonly d: number;
}

export type ShuttleCarrierEvent =
  | ({
      readonly type: "warm" | "live" | "audible" | "returning" | "state";
    } & ShuttleCarrierState)
  | { readonly type: "failed" | "replaced"; readonly id: string };

export type ShuttleCarrierCommand = "play" | "pause" | "seek" | "skip";

interface CarrierModule {
  shuttleCarrierStandby?(id: string, film: ShuttleCarrierFilm | null): Promise<void>;
  shuttleCarrierState?(id: string): Promise<ShuttleCarrierState | null>;
  shuttleCarrierCarry?(id: string, film: ShuttleCarrierFilm | null): Promise<boolean>;
  shuttleCarrierAdopt?(id: string, newId: string): Promise<ShuttleCarrierState | null>;
  shuttleCarrierCommand?(id: string, name: ShuttleCarrierCommand, value: number): Promise<void>;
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

/**
 * The film's screen was left inside the app: the carrier has the sound from now (its warm player, already in step,
 * or a new one from `film`). True when it is audible already; otherwise an "audible" event follows.
 */
export async function shuttleCarrierCarry(id: string, film: ShuttleCarrierFilm | null) {
  try {
    return (await native?.shuttleCarrierCarry?.(id, film)) ?? false;
  } catch {
    return false;
  }
}

/** A player takes over the carried film; later calls and events use `newId`. */
export async function shuttleCarrierAdopt(id: string, newId: string) {
  try {
    return (await native?.shuttleCarrierAdopt?.(id, newId)) ?? null;
  } catch {
    return null;
  }
}

export function shuttleCarrierCommand(id: string, name: ShuttleCarrierCommand, value = 0) {
  void native?.shuttleCarrierCommand?.(id, name, value)?.catch(() => {});
}

/** Files whose position the now-playing bar's close forgot; their next player starts from the beginning. */
const forgotten = new Set<string>();

export function forgetShuttlePosition(key: string) {
  forgotten.add(key);
}

/** Whether `key`'s position was forgotten since its player last loaded (and clears it). */
export function takeForgottenShuttlePosition(key: string) {
  return forgotten.delete(key);
}

export function shuttleCarrierStop(id: string, fade: boolean) {
  void native?.shuttleCarrierStop?.(id, fade)?.catch(() => {});
}

export function subscribeShuttleCarrier(listener: (event: ShuttleCarrierEvent) => void) {
  const subscription = native?.addListener?.("shuttleCarrier", listener);
  return () => subscription?.remove();
}
