import { useEffect, useId, useState } from "react";

import {
  type LocalNodeClient,
  MAX_TURN_INPUT_BYTES,
  type Session,
  type TurnSendResult,
} from "@maiaos/sdk";

import {
  busyText,
  type CommandCall,
  type CommandFailure,
  type CommandState,
  useCommand,
} from "../../../../command/index.js";
import { useHost } from "../../../../host/index.js";

import { SteerInput } from "./steer-view.js";

/** One message to send: the text, and the Session revision the person saw. */
export type Message = {
  readonly expectedRevision: string;
  readonly text: string;
};

/** The SDK call of a send: the message as a text turn of the Session, under the command's ID. */
export const sendMessage =
  (client: LocalNodeClient, sessionId: string) =>
  (
    { expectedRevision, text }: Message,
    { commandId, options }: CommandCall,
  ): Promise<TurnSendResult> =>
    client.sendTurn(
      {
        commandId,
        expectedRevision,
        input: { text, type: "text" },
        sessionId,
      },
      options,
    );

const CODE_TEXT: Readonly<Record<string, string>> = {
  turn_queue_full:
    "The Session already holds as many turns as it may. Wait for one to finish, then send again.",
};

/** A failed send in the words a person reads. */
export const failureText = (failure: CommandFailure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "The Session changed before the message arrived. It is read again every 2 seconds; send the message again.";
    case "denied":
      return "This session may not send messages.";
    case "invalid":
      return "The Node refused this message.";
    case "offline":
      return "The Node did not answer. The message may have been sent: check the transcript, or retry the same send.";
    case "unavailable":
      return "This Node does not accept messages yet.";
    case "unknown":
      return (
        (failure.code === undefined ? undefined : CODE_TEXT[failure.code]) ??
        "The Node could not take the message."
      );
  }
};

const statusOf = (
  state: CommandState<TurnSendResult>,
  accepting: boolean,
  sessionState: Session["state"],
): string => {
  switch (state.status) {
    case "done":
      return "Sent.";
    case "failed":
      return failureText(state);
    case "idle":
      return accepting
        ? ""
        : `This Session is ${sessionState}. It takes messages while it runs.`;
    case "running":
      return "Sending the message…";
  }
};

const encoder = new TextEncoder();

/** The Node did not answer a send: it may hold the message, so a retry under the same command ID sends it again, never a new send. */
const retryOffered = (state: CommandState<TurnSendResult>): boolean =>
  state.status === "failed" && state.reason === "offline";

/** The status line of a send, and the retry button after a send the Node did not answer. */
const SendOutcome = ({
  accepting,
  id,
  onRetry,
  sessionState,
  state,
}: {
  readonly accepting: boolean;
  readonly id: string;
  readonly onRetry: () => void;
  readonly sessionState: Session["state"];
  readonly state: CommandState<TurnSendResult>;
}) => (
  <>
    {retryOffered(state) ? (
      <button onClick={onRetry} type="button">
        Retry send
      </button>
    ) : null}
    <p
      className="composer-status"
      data-status={state.status}
      id={id}
      role="status"
    >
      {statusOf(state, accepting, sessionState)}
    </p>
  </>
);

/** What a person writes and sends to a Session, as a view of the draft and of the send command. */
export const ComposerView = ({
  accepting,
  draft,
  onDraft,
  onRetry,
  onSend,
  sessionState,
  state,
}: {
  /** Whether the Session takes a turn now: the Node refuses one in any state but running. */
  readonly accepting: boolean;
  readonly draft: string;
  readonly onDraft: (text: string) => void;
  readonly onRetry: () => void;
  readonly onSend: () => void;
  readonly sessionState: Session["state"];
  readonly state: CommandState<TurnSendResult>;
}) => {
  const id = useId();
  const running = state.status === "running";
  const tooLong = encoder.encode(draft).byteLength > MAX_TURN_INPUT_BYTES;
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <label htmlFor={id}>Message</label>
      <textarea
        aria-describedby={`${id}-status`}
        aria-invalid={tooLong}
        id={id}
        onChange={(event) => {
          onDraft(event.currentTarget.value);
        }}
        rows={3}
        value={draft}
      />
      {tooLong ? (
        <p className="composer-error">
          The message is longer than {MAX_TURN_INPUT_BYTES} bytes.
        </p>
      ) : null}
      <div className="composer-actions">
        <button
          disabled={
            running ||
            retryOffered(state) ||
            !accepting ||
            tooLong ||
            draft.trim().length === 0
          }
          type="submit"
        >
          Send
        </button>
        <SendOutcome
          accepting={accepting}
          id={`${id}-status`}
          onRetry={onRetry}
          sessionState={sessionState}
          state={state}
        />
      </div>
    </form>
  );
};

/** The draft once the Node accepts the send of `sent`: empty when the draft still equals `sent`, else the text the person typed since. */
export const unsentDraft = (draft: string, sent: string): string =>
  draft === sent ? "" : draft;

/**
 * Sends a message to the Session at the Session's current revision, and shows
 * the steer input while a turn runs. The draft stays after a failed send and
 * clears once the Node accepted the message, unless the person kept typing
 * meanwhile. An accepted send asks for a read of the Session at once
 * (`refresh`), so the next send binds to the new revision.
 */
export const Composer = ({
  refresh,
  runningTurnId,
  session,
}: {
  /** Reads the Session again now; the composer calls it after a send or a steer the Node accepted. */
  readonly refresh: () => void;
  /** The turn that runs now, when one does. */
  readonly runningTurnId?: string;
  readonly session: Session;
}) => {
  const { client } = useHost();
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState("");
  const [cleared, setCleared] = useState<TurnSendResult | undefined>();
  const { retry, start, state } = useCommand(sendMessage(client, session.id));
  useEffect(() => {
    if (state.status === "done") refresh();
  }, [refresh, state]);
  if (state.status === "done" && state.receipt !== cleared) {
    setCleared(state.receipt);
    setDraft(unsentDraft(draft, sent));
  }
  return (
    <>
      <ComposerView
        accepting={session.state === "running"}
        draft={draft}
        onDraft={setDraft}
        onRetry={retry}
        onSend={() => {
          setSent(draft);
          start({ expectedRevision: session.revision, text: draft });
        }}
        sessionState={session.state}
        state={state}
      />
      <div className="composer-steer">
        {runningTurnId === undefined ? null : (
          <p className="composer-note">
            A turn is running. A message you send waits behind it; steer changes
            the running turn now.
          </p>
        )}
        <SteerInput
          onDone={refresh}
          sessionId={session.id}
          sessionRevision={session.revision}
          {...(runningTurnId === undefined ? {} : { turnId: runningTurnId })}
        />
      </div>
    </>
  );
};
