import { useEffect, useId, useState } from "react";

import {
  type LocalNodeCallResult,
  type LocalNodeClient,
  MAX_TURN_INPUT_BYTES,
} from "@maiaos/sdk";

import {
  busyText,
  type PreviewConfirmRun,
  type PreviewConfirmState,
  usePreviewConfirm,
} from "../../../command/index.js";
import { useHost } from "../../../host/index.js";
import { Meta, Moment } from "../../../screens/index.js";

type SteerPreview = LocalNodeCallResult<"turn.steer.preview">;

type Steered = LocalNodeCallResult<"turn.steer.confirm">;

type SteerState = PreviewConfirmState<SteerPreview, Steered>;

type FailedState = Extract<SteerState, { readonly status: "failed" }>;

/** What a person gives to steer: the words, the running turn and the Session revision the screen read. */
export type SteerDraft = {
  readonly sessionRevision: string;
  readonly text: string;
  readonly turnId: string;
};

/**
 * The two requests of a steer, on the SDK's typed call: the preview of a draft,
 * then the confirmation that sends back what the preview bound (its input,
 * digest, proof and expiry) under the same command ID.
 */
export const steerRun = (
  client: LocalNodeClient,
): PreviewConfirmRun<SteerDraft, SteerPreview, Steered> => ({
  confirm: (_draft, preview, { commandId, options }) =>
    client.call(
      "turn.steer.confirm",
      {
        commandId,
        expectedRevision: preview.expectedRevision,
        input: preview.input,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
        turnId: preview.turnId,
        validUntil: preview.validUntil,
      },
      options,
    ),
  preview: ({ sessionRevision, text, turnId }, { commandId, options }) =>
    client.call(
      "turn.steer.preview",
      {
        commandId,
        expectedRevision: sessionRevision,
        input: { text, type: "text" },
        turnId,
      },
      options,
    ),
});

/** Why the Node would refuse this steer text, in the person's words, or `undefined` when it takes it. */
export const steerProblem = (text: string): string | undefined => {
  if (text.trim() === "") return "Enter what to tell the running turn.";
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > MAX_TURN_INPUT_BYTES
    ? `The steer is ${String(bytes)} bytes. The limit is ${String(MAX_TURN_INPUT_BYTES)}.`
    : undefined;
};

const PATH_PREVIEW: Readonly<Record<SteerPreview["path"], string>> = {
  "interrupt-restart":
    "Warning: this executor cannot take input mid-turn. Confirming interrupts the running turn and its in-flight work is discarded. Your text then runs as the next turn.",
  native: "Delivered into the running turn.",
};

const PATH_DONE: Readonly<Record<Steered["path"], string>> = {
  "interrupt-restart":
    "The running turn was interrupted and its in-flight work discarded. Your text runs as the next turn.",
  native: "Delivered into the running turn.",
};

const DELIVERY_TEXT: Readonly<Record<Steered["delivery"], string>> = {
  duplicate: "Duplicate: the Node had already taken this steer",
  new: "New",
};

/**
 * The words for a refused or unanswered steer. The Node refuses a steer of a
 * turn that is not running, of a stale Session revision or of an expired
 * preview as `storage_conflict`, and one the executor cannot take as
 * `command_not_implemented`; the SDK's `conflict` and `unavailable` carry
 * those.
 */
const failureText = (failure: FailedState): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return failure.stage === "confirm"
        ? "The steer was not sent: the preview expired, the turn is no longer running, or the Session changed. Preview again."
        : "The turn is no longer running, or the Session changed since this page read it. Wait for the Session to update, then preview again.";
    case "denied":
      return "This session may not steer a turn.";
    case "invalid":
    case "unknown":
      return "The Node could not take the steer.";
    case "offline":
      return failure.stage === "confirm"
        ? "The Node did not answer, so the steer may already have been sent. Try again to find out."
        : "The Node did not answer. Try again.";
    case "unavailable":
      return "This Node, or this Session's executor, cannot take a steer.";
  }
};

/** The preview the command holds: after a preview, during its confirmation, and after a confirmation the Node did not answer. */
const heldPreview = (state: SteerState): SteerPreview | undefined =>
  state.status === "previewed" ||
  state.status === "confirming" ||
  state.status === "failed"
    ? state.preview
    : undefined;

const statusText = (state: SteerState): string => {
  switch (state.status) {
    case "confirming":
      return "Sending the steer…";
    case "done":
      return PATH_DONE[state.receipt.path];
    case "failed":
      return failureText(state);
    case "idle":
      return "";
    case "previewed":
      return "Preview ready. Read the path, then confirm the steer.";
    case "previewing":
      return "Asking the Node for a preview…";
  }
};

const PreviewPanel = ({
  onBack,
  onConfirm,
  onRetry,
  preview,
  state,
}: {
  readonly onBack: () => void;
  readonly onConfirm: () => void;
  readonly onRetry: () => void;
  readonly preview: SteerPreview;
  readonly state: SteerState;
}) => {
  const busy = state.status === "confirming";
  return (
    <section aria-label="Steer preview" className="steer-preview">
      <Meta
        items={[
          ["Turn", preview.turnId],
          ["Valid until", <Moment iso={preview.validUntil} key="until" />],
        ]}
      />
      <p className="steer-text">{preview.input.text}</p>
      <p className="steer-path" data-path={preview.path}>
        {PATH_PREVIEW[preview.path]}
      </p>
      <div className="steer-actions">
        {state.status === "failed" ? (
          <button onClick={onRetry} type="button">
            Try again
          </button>
        ) : (
          <button disabled={busy} onClick={onConfirm} type="button">
            Confirm steer
          </button>
        )}
        <button disabled={busy} onClick={onBack} type="button">
          Edit steer
        </button>
      </div>
    </section>
  );
};

/**
 * The text field. It owns the draft and whether the person tried to preview,
 * so a reason to refuse shows after a try, not before; `initial` seeds the
 * draft when the form appears, such as after "Edit steer".
 */
const SteerForm = ({
  busy,
  initial,
  onPreview,
}: {
  readonly busy: boolean;
  readonly initial: string;
  readonly onPreview: (text: string) => void;
}) => {
  const id = useId();
  const [text, setText] = useState(initial);
  const [attempted, setAttempted] = useState(false);
  const problem = attempted ? steerProblem(text) : undefined;
  return (
    <form
      className="steer-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (steerProblem(text) === undefined) onPreview(text);
      }}
    >
      <div className="steer-field">
        <label htmlFor={id}>Steer the running turn</label>
        <textarea
          aria-describedby={problem === undefined ? undefined : `${id}-error`}
          aria-invalid={problem !== undefined}
          disabled={busy}
          id={id}
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
          rows={3}
          value={text}
        />
        {problem === undefined ? null : (
          <p className="steer-error" id={`${id}-error`} role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="steer-actions">
        <button disabled={busy} type="submit">
          Preview steer
        </button>
      </div>
    </form>
  );
};

const Done = ({
  onAgain,
  result,
}: {
  readonly onAgain: () => void;
  readonly result: Steered;
}) => (
  <>
    <Meta
      items={[
        ["Delivery", DELIVERY_TEXT[result.delivery]],
        ["Turn", result.turn.id],
      ]}
    />
    <div className="steer-actions">
      <button onClick={onAgain} type="button">
        Steer again
      </button>
    </div>
  </>
);

/** What the steer screen needs to draw one steer and the state of its command. */
export type SteerViewProps = {
  /** The text the form starts with: what the person last sent to preview, or empty. */
  readonly initial: string;
  readonly onAgain: () => void;
  readonly onBack: () => void;
  readonly onConfirm: () => void;
  readonly onPreview: (text: string) => void;
  readonly onRetry: () => void;
  readonly state: SteerState;
};

const Stage = ({
  initial,
  onAgain,
  onBack,
  onConfirm,
  onPreview,
  onRetry,
  state,
}: SteerViewProps) => {
  const preview = heldPreview(state);
  if (state.status === "done")
    return <Done onAgain={onAgain} result={state.receipt} />;
  if (preview !== undefined)
    return (
      <PreviewPanel
        onBack={onBack}
        onConfirm={onConfirm}
        onRetry={onRetry}
        preview={preview}
        state={state}
      />
    );
  return (
    <SteerForm
      busy={state.status === "previewing"}
      initial={initial}
      onPreview={onPreview}
    />
  );
};

/**
 * The text field, the Node's preview of the steer with the path it takes, or
 * the result, by the state of the command, with one status line that words
 * each change. It renders and nothing else: the caller holds the text and the
 * command.
 */
export const SteerView = (props: SteerViewProps) => (
  <section className="steer">
    <Stage {...props} />
    <p className="steer-status" data-status={props.state.status} role="status">
      {statusText(props.state)}
    </p>
  </section>
);

/**
 * The turn a steer is for: the turn that runs now while the command is idle,
 * and the turn the command started for after that, so a preview, a
 * confirmation in flight or an outcome stays on screen when its turn ends or
 * another one starts, until the person closes it and the command is idle again.
 */
export const steerTurn = (
  state: SteerState,
  running: string | undefined,
  started: string | undefined,
): string | undefined => (state.status === "idle" ? running : started);

const SessionSteer = ({
  onDone,
  sessionRevision,
  turnId,
}: {
  readonly onDone: () => void;
  readonly sessionRevision: string;
  readonly turnId?: string;
}) => {
  const { client } = useHost();
  const steer = usePreviewConfirm(steerRun(client));
  const [sent, setSent] = useState("");
  const [started, setStarted] = useState<string | undefined>();
  useEffect(() => {
    if (steer.state.status === "done") onDone();
  }, [onDone, steer.state]);
  const target = steerTurn(steer.state, turnId, started);
  if (target === undefined) return null;
  return (
    <SteerView
      initial={sent}
      onAgain={() => {
        steer.reset();
        setSent("");
      }}
      onBack={() => {
        steer.reset();
      }}
      onConfirm={() => {
        steer.confirm();
      }}
      onPreview={(text) => {
        setStarted(target);
        setSent(text);
        steer.start({ sessionRevision, text, turnId: target });
      }}
      onRetry={() => {
        steer.retry();
      }}
      state={steer.state}
    />
  );
};

/**
 * Steers the running turn of a Session: a text field, the Node's preview with
 * the path its executor takes (native, or interrupt-and-restart that discards
 * the turn's in-flight work), and the confirmation. It shows nothing while no
 * turn runs and no steer is open, and keeps a steer that began on a turn on
 * screen after that turn ends (see `steerTurn`). `onDone` runs when the Node
 * accepted a steer, so the caller can read the Session again. A different
 * Session starts a new steer, so a preview never carries over to another
 * Session.
 */
export const SteerInput = ({
  onDone,
  sessionId,
  sessionRevision,
  turnId,
}: {
  readonly onDone: () => void;
  readonly sessionId: string;
  readonly sessionRevision: string;
  /** The turn that runs now, when one does. */
  readonly turnId?: string;
}) => (
  <SessionSteer
    key={sessionId}
    onDone={onDone}
    sessionRevision={sessionRevision}
    {...(turnId === undefined ? {} : { turnId })}
  />
);
