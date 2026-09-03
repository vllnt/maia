import "../styles/global.css";

import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { PlatformNodeStatusClientProvider } from "../platform/platform-node-status-client";
import { PlatformSingleSessionClientProvider } from "../platform/platform-single-session-client";
import { MaiaDesignSystemProvider } from "../ui/design-system-provider";

export default function RootLayout() {
  return (
    <MaiaDesignSystemProvider>
      <PlatformNodeStatusClientProvider>
        <PlatformSingleSessionClientProvider>
          <SafeAreaProvider>
            <Stack screenOptions={{ headerShown: false }} />
          </SafeAreaProvider>
        </PlatformSingleSessionClientProvider>
      </PlatformNodeStatusClientProvider>
    </MaiaDesignSystemProvider>
  );
}
