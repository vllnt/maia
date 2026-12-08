import { useId, useState } from "react";

import type { Approval, ApprovalRespondResult } from "@maiaos/sdk";

import type { CommandState } from "../../command/index.js";

import { answering, type Decision, denial } from "./respond.js";
import { failureText, STATUS_LABEL } from "./words.js";

type Choose = (decision: Decision) => void;

const ApproveButtons = ({
  busy,
  forSessionOffered,
  onChoose,
}: {
  readonly busy: boolean;
  readonly forSessionOffered: boolean;
  readonly onChoose: Choose;
}) => (
  <div className="inbox-actions">
    <button
      className="inbox-primary"
      disabled={busy}
      onClick={() => {
        onChoose({ decision: "approve" });
      }}
      type="button"
    >
      Approve
    </button>
    {forSessionOffered ? (
      <>
        <button
          disabled={busy}
          onClick={() => {
            onChoose({ decision: "approve_for_session" });
          }}
          type="button"
        >
          Approve for this Session
        </button>
        <p className="inbox-hint">
          Approve for this Session lets the worker repeat this kind of request
          for the rest of the Session.
        </p>
      </>
    ) : null}
  </div>
);

/** The decision that gives an answer to a question: the label of the option chosen, else the text typed. */
const answerOf = (
  options: Approval["options"],
  draft: string,
): Decision | undefined =>
  answering(
    options === undefined
      ? draft
      : (options.find(({ optionId }) => optionId === draft)?.label ?? ""),
  );

const QuestionForm = ({
  busy,
  onChoose,
  options,
}: {
  readonly busy: boolean;
  readonly onChoose: Choose;
  readonly options: Approval["options"];
}) => {
  const id = useId();
  const [draft, setDraft] = useState("");
  const decision = answerOf(options, draft);
  return (
    <form
      className="inbox-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (decision !== undefined) onChoose(decision);
      }}
    >
      {options === undefined ? (
        <div className="inbox-field">
          <label htmlFor={id}>Your answer</label>
          <textarea
            id={id}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
            }}
            rows={3}
            value={draft}
          />
        </div>
      ) : (
        <fieldset className="inbox-options">
          <legend>Your answer</legend>
          {options.map(({ label, optionId }) => (
            <label className="inbox-option" key={optionId}>
              <input
                checked={draft === optionId}
                name={id}
                onChange={() => {
                  setDraft(optionId);
                }}
                type="radio"
                value={optionId}
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      <div className="inbox-actions">
        <button disabled={busy || decision === undefined} type="submit">
          Send answer
        </button>
      </div>
    </form>
  );
};

const DenyForm = ({
  busy,
  onChoose,
}: {
  readonly busy: boolean;
  readonly onChoose: Choose;
}) => {
  const id = useId();
  const [reason, setReason] = useState("");
  return (
    <form
      className="inbox-form"
      onSubmit={(event) => {
        event.preventDefault();
        onChoose(denial(reason));
      }}
    >
      <div className="inbox-field">
        <label htmlFor={id}>Reason for declining (optional)</label>
        <input
          id={id}
          onChange={(event) => {
            setReason(event.currentTarget.value);
          }}
          type="text"
          value={reason}
        />
      </div>
      <div className="inbox-actions">
        <button disabled={busy} type="submit">
          Decline
        </button>
      </div>
    </form>
  );
};

const statusOf = (state: CommandState<ApprovalRespondResult>): string => {
  switch (state.status) {
    case "done":
      return `${STATUS_LABEL[state.receipt.approval.status]}.${
        state.receipt.delivery === "duplicate"
          ? " The Node had already recorded this answer."
          : ""
      }`;
    case "failed":
      return failureText(state);
    case "idle":
      return "";
    case "running":
      return "Sending your answer…";
  }
};

/**
 * What a person does with a request: approve it (the primary choice), answer
 * it when it asks a question, or decline it with the reason the worker
 * receives, and what came of the last answer. A request that is
 * no longer waiting offers no decision. Every control is off while an answer
 * is in flight, and a retry follows an answer the Node did not acknowledge.
 */
export const AnswerView = ({
  approval,
  onChoose,
  onRetry,
  state,
}: {
  readonly approval: Approval;
  readonly onChoose: Choose;
  readonly onRetry: () => void;
  readonly state: CommandState<ApprovalRespondResult>;
}) => {
  const busy = state.status === "running";
  return (
    <div className="inbox-answer">
      {approval.status === "pending" ? (
        <>
          {approval.kind === "question" ? (
            <QuestionForm
              busy={busy}
              onChoose={onChoose}
              options={approval.options}
            />
          ) : (
            <ApproveButtons
              busy={busy}
              forSessionOffered={approval.forSessionOffered}
              onChoose={onChoose}
            />
          )}
          <DenyForm busy={busy} onChoose={onChoose} />
        </>
      ) : null}
      {state.status === "failed" && state.reason === "offline" ? (
        <div className="inbox-actions">
          <button onClick={onRetry} type="button">
            Retry answer
          </button>
        </div>
      ) : null}
      <p className="inbox-status" data-status={state.status} role="status">
        {statusOf(state)}
      </p>
    </div>
  );
};
