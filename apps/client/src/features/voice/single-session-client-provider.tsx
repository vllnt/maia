import { createContext, type ReactNode, useContext, useMemo } from "react";

import {
  type SingleSessionPlatform,
  unavailableRealtimeTokenService,
  unavailableVoiceOrchestratorService,
  unavailableVoicePiRelayService,
} from "@maiaos/client-core/single-session";
import { unavailableWorkspaceScopeService } from "@maiaos/client-core/workspace-scope";

const unavailablePlatform: SingleSessionPlatform = {
  orchestrator: unavailableVoiceOrchestratorService,
  piRelay: unavailableVoicePiRelayService,
  realtimeAvailability: "unavailable",
  realtimeToken: unavailableRealtimeTokenService,
  sessionAvailability: "unavailable",
  workspaceContext: unavailableWorkspaceScopeService,
};

const SingleSessionContext =
  createContext<SingleSessionPlatform>(unavailablePlatform);

export function SingleSessionClientProvider({
  children,
  platform,
}: {
  children: ReactNode;
  platform: SingleSessionPlatform;
}) {
  const value = useMemo(() => platform, [platform]);
  return (
    <SingleSessionContext.Provider value={value}>
      {children}
    </SingleSessionContext.Provider>
  );
}

export const useSingleSessionClient = (): SingleSessionPlatform =>
  useContext(SingleSessionContext);
