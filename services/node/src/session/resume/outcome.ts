import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

/** Why Maia leaves a cut Session for a person. */
export type AutoResumeSkip =
  | "ledger_dispatch"
  | "limit_reached"
  | "refused"
  | "waiting_on_person"
  | "written_since";

/**
 * What a Node start does for a Session whose turn it cut: resume it, leave it
 * for a person, or leave it to the message a person queued behind the cut turn.
 */
export type AutoResumeOutcome =
  | {
      /** A queued turn runs after this start, as written; the start sends no resume note. */
      readonly outcome: "queued_behind";
      readonly sessionId: string;
      readonly turnId: string;
    }
  | {
      /** The Node's own error code when a refusal came from the turn send. */
      readonly code?: string;
      readonly outcome: "skipped";
      readonly reason: AutoResumeSkip;
      readonly sessionId: string;
      readonly turnId: string;
    }
  | {
      readonly outcome: "resumed";
      readonly resumeTurnId: string;
      readonly sessionId: string;
      readonly turnId: string;
    };

/** What a Node start asks of the store: resume the turns it cut, within the cap. */
export type AutoResumeRequest = {
  /** Automatic resumes allowed per Session in a rolling hour. */
  readonly limit: number;
  /** The start of this recovery: a turn it cuts changes at or after this instant. */
  readonly since: string;
};

export type AutoResumeOperation = (
  request: AutoResumeRequest,
) => Effect.Effect<readonly AutoResumeOutcome[], NodeRuntimeError>;
