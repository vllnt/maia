import { useMemo } from "react";

import {
  type InteractionsState,
  makeInteractionsView,
} from "@maiaos/client-core/records";

import { useRecords } from "./use-records.js";

/** The live Interactions of one Session. */
export const useInteractions = (
  projectId: string,
  sessionId: string,
): InteractionsState => {
  const source = useMemo(
    () => ({
      make: (emit: (state: InteractionsState) => void) =>
        makeInteractionsView({ projectId, sessionId }, emit),
    }),
    [projectId, sessionId],
  );
  return useRecords(source);
};
