import { unavailableRealtimeTokenService } from "@maiaos/client-core/single-session";
import type { ReactNode } from "react";

import { SingleSessionClientProvider } from "../features/voice/single-session-client-provider";

export function PlatformSingleSessionClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <SingleSessionClientProvider
      platform={{
        realtimeAvailability: "unavailable",
        realtimeToken: unavailableRealtimeTokenService,
        sessionAvailability: "unavailable",
      }}
    >
      {children}
    </SingleSessionClientProvider>
  );
}
