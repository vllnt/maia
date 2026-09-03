import { createContext, type ReactNode, useContext, useMemo } from "react";

import {
  type NodeStatusPlatform,
  unavailableNodeStatusClient,
} from "@maiaos/client-core/node-status";

const unavailablePlatform: NodeStatusPlatform = {
  availability: "unavailable",
  service: unavailableNodeStatusClient,
};

const NodeStatusContext =
  createContext<NodeStatusPlatform>(unavailablePlatform);

export function NodeStatusClientProvider({
  children,
  platform,
}: {
  readonly children: ReactNode;
  readonly platform: NodeStatusPlatform;
}) {
  const value = useMemo(() => platform, [platform]);
  return (
    <NodeStatusContext.Provider value={value}>
      {children}
    </NodeStatusContext.Provider>
  );
}

export const useNodeStatusClient = (): NodeStatusPlatform =>
  useContext(NodeStatusContext);
