import { MAX_SESSION_PENDING_TURNS } from "@maiaos/protocol";

import { defaultAdmissionCaps } from "../../configuration/index.js";

export const sessionRuntimePolicy = {
  maximumActiveSessions: defaultAdmissionCaps.maximumActiveSessions,
  maximumPendingTurnsPerSession: MAX_SESSION_PENDING_TURNS,
  // Recovery must still see persisted work after an operator lowers the cap.
  maximumSupportedActiveSessions: 64,
} as const;
