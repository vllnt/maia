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
 * What a Node start does for a Session whose turn it cut: resume it, with the
 * note ahead of any message queued behind the cut turn, leave it for a person,
 * or, when no note may go, leave it to the message queued behind the cut turn.
 */
export type AutoResumeOutcome =
  | {
      /** The Node's own error code when a refusal came from the turn send. */
      readonly code?: string;
      /** A queued turn runs after this start, as written, because no resume note may go first. */
      readonly outcome: "queued_behind";
      /** Why no note went. */
      readonly reason: AutoResumeSkip;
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
      /** The turn that carries the resume: the cut turn itself, or a note turn for one an older Node settled. */
      readonly resumeTurnId: string;
      readonly sessionId: string;
      readonly turnId: string;
    };

/** What a Node start asks of the store: resume the turns it cut, within the cap. */
export type AutoResumeRequest = {
  /** Automatic resumes allowed per Session in a rolling hour. */
  readonly limit: number;
};

export type AutoResumeOperation = (
  request: AutoResumeRequest,
) => Effect.Effect<readonly AutoResumeOutcome[], NodeRuntimeError>;
