import { createDesktopNodeStatusPlatform } from "@maiaos/platform-services/desktop-node-status";
import type { ReactNode } from "react";

import { NodeStatusClientProvider } from "../features/node-status/node-status-client-provider";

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
