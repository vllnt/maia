import "../styles/global.css";

import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  PlatformNodeStatusClientProvider,
  PlatformSingleSessionClientProvider,
} from "../platform";
import { MaiaDesignSystemProvider } from "../ui/theme";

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
