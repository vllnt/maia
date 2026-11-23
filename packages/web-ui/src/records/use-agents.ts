import { useMemo } from "react";

import { type AgentsState, makeAgentsView } from "@maiaos/client-core/records";

import { useRecords } from "./use-records.js";

/** The live Agents of one Project. */
export const useAgents = (projectId: string): AgentsState => {
  const source = useMemo(
    () => ({
      make: (emit: (state: AgentsState) => void) =>
        makeAgentsView({ projectId }, emit),
    }),
    [projectId],
  );
  return useRecords(source);
};
