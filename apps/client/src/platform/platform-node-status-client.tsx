import {
  type NodeStatusPlatform,
  unavailableNodeStatusClient,
} from "@maiaos/client-core/node-status";
import type { ReactNode } from "react";

import { NodeStatusClientProvider } from "../features/node-status/node-status-client-provider";

const platform: NodeStatusPlatform = {
  availability: "unavailable",
  service: unavailableNodeStatusClient,
};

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
