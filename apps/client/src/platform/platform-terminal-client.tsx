import type { ReactNode } from "react";

import { TerminalClientProvider } from "../features/terminal/terminal-client-provider";
import { unavailableTerminalClient } from "../features/terminal/terminal-unavailable-adapter";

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
