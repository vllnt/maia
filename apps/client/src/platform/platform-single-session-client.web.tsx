import { createDesktopSingleSessionPlatform } from "@maiaos/platform-services/desktop-voice";
import type { ReactNode } from "react";

import { SingleSessionClientProvider } from "../features/voice/single-session-client-provider";

const platform = createDesktopSingleSessionPlatform();

export function PlatformSingleSessionClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <SingleSessionClientProvider platform={platform}>
      {children}
    </SingleSessionClientProvider>
  );
}
