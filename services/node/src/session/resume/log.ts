import { Effect } from "effect";

import type { AutoResumeOutcome } from "./outcome.js";

const LOG_NAMES = {
  ["queued_behind"]: "maia.node.session_resumed_without_note",
  resumed: "maia.node.session_auto_resumed",
  skipped: "maia.node.session_left_cut",
} as const;

/** One line per cut turn: its resume, why it sent no note, or why it waits for a person. */
export const logAutoResumeOutcome = (outcome: AutoResumeOutcome) =>
  Effect.logInfo(
    LOG_NAMES[outcome.outcome],
    new Map<string, unknown>([
      ...(outcome.outcome === "resumed"
        ? [["resumeTurnId", outcome.resumeTurnId] as const]
        : [
            ["code", outcome.code] as const,
            ["reason", outcome.reason] as const,
          ]),
      ["sessionId", outcome.sessionId],
      ["turnId", outcome.turnId],
    ]),
  );
