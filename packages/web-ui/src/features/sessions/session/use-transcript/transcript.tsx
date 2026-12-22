import type { Turn } from "@maiaos/sdk";

import type { Fault } from "../../../../host/index.js";
import { Moment } from "../../../../screens/index.js";

import type { TranscriptSnapshot, TranscriptTurn } from "./use-transcript.js";

type FailureReason = Extract<
  Turn,
  { readonly failureReason: string }
>["failureReason"];

const STATE_LABEL: Readonly<Record<Turn["state"], string>> = {
  completed: "Completed",
  dispatching: "Starting",
  failed: "Failed",
  interrupted: "Interrupted",
  "outcome-unknown": "Outcome unknown",
  queued: "Queued",
  running: "Running",
};

const REASON_TEXT: Readonly<Record<FailureReason, string>> = {
  approval_required: "an approval was required",
  output_limit_exceeded: "the output grew past its limit",
  protocol_invalid: "the runtime sent a message the Node could not read",
  repository_changed: "the repository changed under the turn",
  runtime_exited: "the runtime exited",
  runtime_failed: "the runtime failed",
  turn_deadline_exceeded: "the turn ran past its deadline",
  turn_rejected: "the turn was rejected",
};

const staleText = (fault: Fault, what: string): string => {
  switch (fault) {
    case "denied":
      return `This session may no longer read ${what}. Showing the last read.`;
    case "not_found":
      return `The Node no longer holds ${what}. Showing the last read.`;
    case "offline":
      return "The Node did not answer. Showing the last read.";
    case "unavailable":
      return `The Node no longer serves ${what}. Showing the last read.`;
  }
};

/** Tells a reader that the latest read of `what` failed and the screen shows an earlier one. */
export const StaleNotice = ({
  fault,
  what,
}: {
  readonly fault: Fault;
  /** What the screen read, such as `this Session`. */
  readonly what: string;
}) => (
  <p className="notice" data-state="offline" role="status">
    {staleText(fault, what)}
  </p>
);

/** What a turn says of itself besides its text: why it failed, or that it waits or runs. */
const noteOf = (turn: Turn): string | undefined => {
  switch (turn.state) {
    case "completed":
      return turn.responseText === ""
        ? "The turn finished without a response."
        : undefined;
    case "dispatching":
      return "The turn is starting.";
    case "failed":
      return `The turn failed: ${REASON_TEXT[turn.failureReason]}.${
        turn.failure === undefined ? "" : ` ${turn.failure.message}`
      }`;
    case "interrupted":
      return "The turn was interrupted before it finished.";
    case "outcome-unknown":
      return `The Node cannot tell whether the turn finished: ${REASON_TEXT[turn.failureReason]}.${
        turn.failure === undefined ? "" : ` ${turn.failure.message}`
      }`;
    case "queued":
      return "The turn waits behind other turns.";
    case "running":
      return "The agent is working…";
  }
};

const Response = ({ turn }: { readonly turn: Turn }) => {
  const note = noteOf(turn);
  return (
    <div className="turn-response">
      <p className="turn-author">Agent</p>
      {turn.state === "completed" ? null : (
        <p className="turn-badge" data-state={turn.state}>
          {STATE_LABEL[turn.state]}
        </p>
      )}
      {turn.state === "completed" && turn.responseText !== "" ? (
        <p className="turn-text">{turn.responseText}</p>
      ) : null}
      {note === undefined ? null : <p className="turn-note">{note}</p>}
    </div>
  );
};

const TurnItem = ({ turn }: { readonly turn: TranscriptTurn }) =>
  turn.state === "unavailable" ? (
    <li className="turn" data-state="unavailable">
      <div className="turn-response">
        <p className="turn-note">Turn text unavailable</p>
      </div>
    </li>
  ) : (
    <li className="turn" data-state={turn.state}>
      <div className="turn-message">
        <p className="turn-author">
          You <Moment iso={turn.createdAt} />
        </p>
        <p className="turn-text">{turn.input.text}</p>
      </div>
      <Response turn={turn} />
    </li>
  );

/**
 * The turns of a Session in order: each message the person sent ("You"), then the "Agent"
 * response the Node holds for it, or the state that turn has; a turn whose text
 * the Node did not give keeps its place as a note. The log role makes the list a
 * polite live region, so a screen reader hears a new turn or response as it
 * arrives.
 */
export const TranscriptView = ({
  snapshot: { partial, pruned, stale, total, turns },
}: {
  readonly snapshot: TranscriptSnapshot;
}) => (
  <div className="transcript">
    {partial === undefined ? null : (
      <p className="notice" data-state="reading" role="status">
        Still reading the events of this Session. Newer turns follow.
      </p>
    )}
    {pruned ? (
      <p className="notice" data-state="pruned" role="status">
        The Node pruned older events, so earlier turns are not shown.
      </p>
    ) : null}
    {total > turns.length ? (
      <p className="notice" data-state="truncated" role="status">
        Showing the latest {turns.length} of {total} turns.
      </p>
    ) : null}
    {stale === undefined ? null : (
      <StaleNotice fault={stale} what="this Session" />
    )}
    <div aria-label="Transcript" role="log">
      {turns.length === 0 ? (
        <p className="empty">No messages in this Session yet.</p>
      ) : (
        <ol className="turns">
          {turns.map((turn) => (
            <TurnItem key={turn.id} turn={turn} />
          ))}
        </ol>
      )}
    </div>
  </div>
);
