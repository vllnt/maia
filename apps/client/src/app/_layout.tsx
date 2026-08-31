import "../styles/global.css";

import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { PlatformTerminalClientProvider } from "../platform/platform-terminal-client";
import { MaiaDesignSystemProvider } from "../ui/design-system-provider";

export default function RootLayout() {
  return (
    <MaiaDesignSystemProvider>
      <PlatformTerminalClientProvider>
        <SafeAreaProvider>
          <Stack screenOptions={{ headerShown: false }} />
        </SafeAreaProvider>
      </PlatformTerminalClientProvider>
    </MaiaDesignSystemProvider>
  );
}
