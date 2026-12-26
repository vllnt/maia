import { Effect } from "effect";

import { readAutoResumeLimit } from "../../../configuration/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  type AutoResumeOperation,
  type AutoResumeOutcome,
  type AutoResumeRequest,
  logAutoResumeOutcome,
} from "../../resume/index.js";

/**
 * Reads the cap. Call it before the start settles any cut turn, so an invalid
 * setting stops the start before any turn changes. A limit of 0 turns
 * automatic resumes off.
 */
export const planAutoResume = Effect.fn("Session.planAutoResume")(
  function* (): Effect.fn.Return<AutoResumeRequest, NodeRuntimeError> {
    return { limit: yield* readAutoResumeLimit };
  },
);

/** The start left the Session for the person: their answer, or the request's expiry, resumes it. */
const waits = (outcome: AutoResumeOutcome): boolean =>
  outcome.outcome !== "resumed" && outcome.reason === "waiting_on_person";

/** The Session goes on, now or once its open request settles. */
const continues = (outcome: AutoResumeOutcome): boolean =>
  outcome.outcome !== "skipped" || waits(outcome);

/** The cut turns whose requests stay open, and those of them that wait for the person. */
export type CutTurnsKept = {
  readonly continuing: ReadonlySet<string>;
  readonly waiting: ReadonlySet<string>;
};

const turnsWhere = (
  outcomes: readonly AutoResumeOutcome[],
  keep: (outcome: AutoResumeOutcome) => boolean,
): ReadonlySet<string> =>
  new Set(
    outcomes.flatMap((outcome) => (keep(outcome) ? [outcome.turnId] : [])),
  );

/**
 * Continues each turn the stop cut as the same turn, first in its Session's
 * queue with a resume note for its runtime, within the plan's cap. Call it
 * before the start settles in-flight turns: a turn it does not continue stays
 * in flight for that settle. It reads durable state alone, so it works after
 * the process that held the turn has ended. A Session it leaves cut waits for
 * `maia session resume` or a new turn. It answers the cut turns whose requests
 * stay open: continued; with no resume, behind a queued message, which runs
 * as written; or waiting for a person, whose answer, or the request's expiry,
 * resumes the turn.
 */
export const resumeSessionsCut = Effect.fn("Session.resumeSessionsCut")(
  function* (
    database: { readonly resumeCutSessions: AutoResumeOperation },
    plan: AutoResumeRequest,
  ): Effect.fn.Return<CutTurnsKept, NodeRuntimeError> {
    const outcomes = yield* database.resumeCutSessions(plan);
    yield* Effect.forEach(outcomes, logAutoResumeOutcome, { discard: true });
    return {
      continuing: turnsWhere(outcomes, continues),
      waiting: turnsWhere(outcomes, waits),
    };
  },
);
