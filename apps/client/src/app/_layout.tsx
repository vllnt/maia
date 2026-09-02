import "../styles/global.css";

import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { PlatformSingleSessionClientProvider } from "../platform/platform-single-session-client";
import { MaiaDesignSystemProvider } from "../ui/design-system-provider";

export default function RootLayout() {
  return (
    <MaiaDesignSystemProvider>
      <PlatformSingleSessionClientProvider>
        <SafeAreaProvider>
          <Stack screenOptions={{ headerShown: false }} />
        </SafeAreaProvider>
      </PlatformSingleSessionClientProvider>
    </MaiaDesignSystemProvider>
  );
}
