import type { ReactNode } from "react";

import {
  TerminalClientProvider,
  unavailableTerminalClient,
} from "../features/terminal";

export function PlatformTerminalClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <TerminalClientProvider
      availability="unavailable"
      service={unavailableTerminalClient}
    >
      {children}
    </TerminalClientProvider>
  );
}
