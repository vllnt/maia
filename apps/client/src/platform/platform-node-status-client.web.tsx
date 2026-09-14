import type { ReactNode } from "react";

import { NodeStatusClientProvider } from "../features/node-status/node-status-client-provider";

import { createDesktopNodeStatusPlatform } from "./desktop/desktop-node-status";

const platform = createDesktopNodeStatusPlatform();

export function PlatformNodeStatusClientProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <NodeStatusClientProvider platform={platform}>
      {children}
    </NodeStatusClientProvider>
  );
}
