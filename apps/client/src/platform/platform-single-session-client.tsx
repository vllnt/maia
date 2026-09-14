import {
  unavailableRealtimeTokenService,
  unavailableVoiceOrchestratorService,
  unavailableVoicePiRelayService,
} from "@maiaos/client-core/single-session";
import { unavailableWorkspaceScopeService } from "@maiaos/client-core/workspace-scope";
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
        orchestrator: unavailableVoiceOrchestratorService,
        piRelay: unavailableVoicePiRelayService,
        realtimeAvailability: "unavailable",
        realtimeToken: unavailableRealtimeTokenService,
        sessionAvailability: "unavailable",
        workspaceContext: unavailableWorkspaceScopeService,
      }}
    >
      {children}
    </SingleSessionClientProvider>
  );
}
