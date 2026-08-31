import { createDesktopTerminalPlatform } from "@maiaos/platform-services/desktop-terminal";
import type { ReactNode } from "react";

import { TerminalClientProvider } from "../features/terminal/terminal-client-provider";

const platform = createDesktopTerminalPlatform();

export function PlatformTerminalClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <TerminalClientProvider
      availability={platform.availability}
      service={platform.service}
    >
      {children}
    </TerminalClientProvider>
  );
}
