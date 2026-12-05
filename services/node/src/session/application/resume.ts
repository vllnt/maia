import { DateTime, Effect } from "effect";

import { readAutoResumeLimit } from "../../configuration/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type AutoResumeOperation,
  type AutoResumeOutcome,
  type AutoResumeRequest,
  logAutoResumeOutcome,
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

/** The Session goes on, now or once a person answers the turn's open request. */
const continues = (outcome: AutoResumeOutcome): boolean =>
  outcome.outcome !== "skipped" || outcome.reason === "waiting_on_person";

/**
 * Queues a resume note behind each Session this start cut, within the plan's
 * cap. It reads durable state alone, so it works after the process that held
 * the turn has ended. A Session it leaves cut waits for `maia session resume`
 * or a new turn. It answers the cut turns whose requests stay open: resumed,
 * with the note ahead of any message queued behind the cut turn; with no note,
 * behind that message, which runs as written; or waiting for a person, whose
 * answer resumes the Session.
 */
export const resumeSessionsCut = Effect.fn("Session.resumeSessionsCut")(
  function* (
    database: { readonly resumeCutSessions: AutoResumeOperation },
    plan: AutoResumeRequest,
  ): Effect.fn.Return<ReadonlySet<string>, NodeRuntimeError> {
    const outcomes = yield* database.resumeCutSessions(plan);
    yield* Effect.forEach(outcomes, logAutoResumeOutcome, { discard: true });
    return new Set(
      outcomes.flatMap((outcome) =>
        continues(outcome) ? [outcome.turnId] : [],
      ),
    );
  },
);
