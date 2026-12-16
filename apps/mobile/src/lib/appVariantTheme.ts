import Constants from "expo-constants";

import {
  DEFAULT_MOBILE_THEME_ID,
  resolveMobileThemeIds,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeIds,
  type MobileThemeVariables,
} from "./mobileTheme";

// S-T3 Code (APP_VARIANT=swen) matches Swen's desktop theme "Ocean (Swen)", whose palette is
// the built-in Ocean palette, until another theme is picked in Settings.
const isSwenVariant = Constants.expoConfig?.extra?.appVariant === "swen";
const VARIANT_DEFAULT_THEME_ID: MobileThemeId = isSwenVariant ? "ocean" : DEFAULT_MOBILE_THEME_ID;

export function resolveAppThemeIds(preferences: {
  readonly themeId?: unknown;
  readonly lightThemeId?: unknown;
  readonly darkThemeId?: unknown;
}): MobileThemeIds {
  return resolveMobileThemeIds(
    preferences.themeId === undefined
      ? { ...preferences, themeId: VARIANT_DEFAULT_THEME_ID }
      : preferences,
  );
}

// "Ocean (Swen)"'s custom CSS fades the chat blockquote rule to 4% black / 7% white.
export function withAppVariantThemeOverrides(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  variables: MobileThemeVariables,
): MobileThemeVariables {
  if (!isSwenVariant || themeId !== "ocean") return variables;
  return {
    ...variables,
    "--color-md-blockquote-border":
      appearance === "dark" ? "rgba(255, 255, 255, 0.07)" : "rgba(0, 0, 0, 0.04)",
  };
}
