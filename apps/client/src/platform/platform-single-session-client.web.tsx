import type { ReactNode } from "react";

import { SingleSessionClientProvider } from "../features/voice/single-session-client-provider";

import { createDesktopSingleSessionPlatform } from "./desktop/desktop-voice";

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
