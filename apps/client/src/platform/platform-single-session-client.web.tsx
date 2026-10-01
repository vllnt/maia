import type { ReactNode } from "react";

import { SingleSessionClientProvider } from "../features/voice/session";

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
