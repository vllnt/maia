import { MAX_SESSION_PENDING_TURNS } from "@maiaos/protocol";

export const sessionRuntimePolicy = {
  maximumActiveSessions: 8,
  maximumPendingTurnsPerSession: MAX_SESSION_PENDING_TURNS,
} as const;
