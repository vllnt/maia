import { TamaguiProvider, Theme, useThemeName } from "@tamagui/core";
import type { ReactNode } from "react";
import { useColorScheme, useWindowDimensions } from "react-native";

import {
  type ColorTokens,
  darkColors,
  desktopMinWidth,
  lightColors,
  maiaTamaguiConfig,
} from "./tamagui.config";

export function MaiaDesignSystemProvider({
  children,
}: {
  children: ReactNode;
}) {
  const appearance = useColorScheme();
  const { width } = useWindowDimensions();
  const themeName =
    width >= desktopMinWidth || appearance === "dark" ? "dark" : "light";
  return (
    <TamaguiProvider config={maiaTamaguiConfig} defaultTheme={themeName}>
      <Theme name={themeName}>{children}</Theme>
    </TamaguiProvider>
  );
}

export function useMaiaThemeColors(): ColorTokens {
  return useThemeName().startsWith("dark") ? darkColors : lightColors;
}
