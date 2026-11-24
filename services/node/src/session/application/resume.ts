import { DateTime, Effect } from "effect";

import { readAutoResumeLimit } from "../../configuration/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  AutoResumeOperation,
  AutoResumeOutcome,
  AutoResumeRequest,
} from "../resume/index.js";

/**
 * Reads the cap and marks the start of this recovery. Call it before the start
 * settles any cut turn, so an invalid setting stops the start before any turn
 * changes. A limit of 0 turns automatic resumes off.
 */
export const planAutoResume = Effect.fn("Session.planAutoResume")(
  function* (): Effect.fn.Return<AutoResumeRequest, NodeRuntimeError> {
    return {
      limit: yield* readAutoResumeLimit,
      since: DateTime.formatIso(yield* DateTime.now),
    };
  },
);

const logOutcome = (outcome: AutoResumeOutcome) =>
  outcome.outcome === "queued_behind"
    ? Effect.void
    : Effect.logInfo(
        outcome.outcome === "resumed"
          ? "maia.node.session_auto_resumed"
          : "maia.node.session_left_cut",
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

/**
 * Queues a resume note behind each Session this start cut, within the plan's
 * cap. It reads durable state alone, so it works after the process that held
 * the turn has ended. A Session it leaves cut waits for `maia session resume`
 * or a new turn. It answers the cut turns whose Session goes on: resumed, or
 * with a message queued behind the cut turn, which runs as written.
 */
export const resumeSessionsCut = Effect.fn("Session.resumeSessionsCut")(
  function* (
    database: { readonly resumeCutSessions: AutoResumeOperation },
    plan: AutoResumeRequest,
  ): Effect.fn.Return<ReadonlySet<string>, NodeRuntimeError> {
    const outcomes = yield* database.resumeCutSessions(plan);
    yield* Effect.forEach(outcomes, logOutcome, { discard: true });
    return new Set(
      outcomes.flatMap((outcome) =>
        outcome.outcome === "skipped" ? [] : [outcome.turnId],
      ),
    );
  },
);
