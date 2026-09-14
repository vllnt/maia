import type { ReactNode } from "react";

import { TerminalClientProvider } from "../features/terminal/terminal-client-provider";

import { createDesktopTerminalPlatform } from "./desktop/desktop-terminal";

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
