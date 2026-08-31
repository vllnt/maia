import { createContext, type ReactNode, useContext, useMemo } from "react";

import type { TerminalClientService } from "./terminal-client-port";
export type TerminalClientAvailability = "desktop-local" | "unavailable";

type TerminalClientContextValue = {
  readonly availability: TerminalClientAvailability;
  readonly service: TerminalClientService;
};

const TerminalClientContext = createContext<
  TerminalClientContextValue | undefined
>(undefined);

export function TerminalClientProvider({
  availability,
  children,
  service,
}: {
  availability: TerminalClientAvailability;
  children: ReactNode;
  service: TerminalClientService;
}) {
  const value = useMemo(
    () => ({ availability, service }),
    [availability, service],
  );

  return (
    <TerminalClientContext.Provider value={value}>
      {children}
    </TerminalClientContext.Provider>
  );
}

const useTerminalClientContext = (): TerminalClientContextValue => {
  const value = useContext(TerminalClientContext);
  if (value === undefined) {
    throw new Error("TerminalClientProvider is missing.");
  }
  return value;
};

export const useTerminalClientAvailability = (): TerminalClientAvailability =>
  useTerminalClientContext().availability;

export const useTerminalClientService = (): TerminalClientService =>
  useTerminalClientContext().service;
