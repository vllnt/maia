import { createContext, type ReactNode, useContext } from "react";

import type { InteractionOwner } from "@maiaos/client-core/interaction-view";

import { useInteractionOwner } from "./use-interaction";

const OwnerContext = createContext<InteractionOwner | undefined>(undefined);

/** Keep retry material above responsive drawers and portfolio target mounts. */
export function InteractionOwnerProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const owner = useInteractionOwner();
  return (
    <OwnerContext.Provider value={owner}>{children}</OwnerContext.Provider>
  );
}
export const useOwnedInteractions = () => useContext(OwnerContext);
