import { createContext, type ReactNode, useContext, useMemo } from "react";

import {
  type SingleSessionPlatform,
  unavailableRealtimeTokenService,
} from "@maiaos/client-core/single-session";

const unavailablePlatform: SingleSessionPlatform = {
  realtimeAvailability: "unavailable",
  realtimeToken: unavailableRealtimeTokenService,
  sessionAvailability: "unavailable",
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
