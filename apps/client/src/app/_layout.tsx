import "../styles/global.css";

import type { ErrorBoundaryProps } from "expo-router";
import { Slot } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { BootGate } from "../features/boot";
import { CockpitProvider } from "../features/cockpit";
import { SidebarLayout } from "../features/cockpit/sidebar";
import { InteractionOwnerProvider } from "../features/interaction";
import { PlatformSingleSessionClientProvider } from "../platform";
import { ApplicationShell, InlineState } from "../ui/molecules";
import { MaiaDesignSystemProvider } from "../ui/theme";

function Providers({ children }: { readonly children: React.ReactNode }) {
  return (
    <MaiaDesignSystemProvider>
      <PlatformSingleSessionClientProvider>
        <SafeAreaProvider>{children}</SafeAreaProvider>
      </PlatformSingleSessionClientProvider>
    </MaiaDesignSystemProvider>
  );
}

/**
 * Every route shares one boot gate, one cockpit and one question owner, so
 * moving between pages reloads nothing. The URL decides the page.
 */
export default function RootLayout() {
  return (
    <Providers>
      <ApplicationShell>
        <BootGate>
          <InteractionOwnerProvider>
            <CockpitProvider>
              <SidebarLayout>
                <Slot />
              </SidebarLayout>
            </CockpitProvider>
          </InteractionOwnerProvider>
        </BootGate>
      </ApplicationShell>
    </Providers>
  );
}

export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <Providers>
      <ApplicationShell>
        <InlineState
          action={{
            label: "Try again",
            onPress: () => {
              void retry();
            },
          }}
          text="Something went wrong on this page."
        />
      </ApplicationShell>
    </Providers>
  );
}
