import type { ReactNode } from "react";

import { NodeStatusClientProvider } from "../features/node-status";

import { createDesktopNodeStatusPlatform } from "./desktop";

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
