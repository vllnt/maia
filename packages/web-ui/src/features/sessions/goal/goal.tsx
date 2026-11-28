import { useId, useState } from "react";

import { busyText, type CommandState } from "../../../command/index.js";
import type { Fault } from "../../../host/index.js";
import { type Loaded, Loading } from "../../../records/index.js";
import { Meta, Moment } from "../../../screens/index.js";

import type { Goal, GoalChange, GoalChanged, ShownGoal } from "./operations.js";
import { goalChange, goalProblem, useGoal } from "./use-goal.js";

/** What the goal shows: the goal, a text field to change it, or the step that confirms a clear. */
type Mode = "clear" | "edit" | "view";

type ChangeState = CommandState<GoalChanged>;

type FailedState = Extract<ChangeState, { readonly status: "failed" }>;

const DONE_TEXT: Readonly<Record<GoalChanged["method"], string>> = {
  "goal.clear": "Goal cleared.",
  "goal.set": "Goal set.",
  "goal.update": "Goal updated.",
};

const FAULT_TITLE: Readonly<Record<Fault, string>> = {
  denied: "Not allowed",
  not_found: "Not found",
  offline: "Node not answering",
  unavailable: "Not on this Node yet",
};

const FAULT_TEXT: Readonly<Record<Fault, string>> = {
  denied: "This session may not read this Session's goal.",
  not_found: "The Node holds no goal for this Session.",
  offline: "The goal returns when the Node answers.",
  unavailable: "This Node does not keep Session goals yet.",
};

/** The words for a failed change; `unavailable` after a goal that read means the executor, not the Node. */
const failureText = (failure: FailedState): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "The goal changed elsewhere. Reload it, then try again.";
    case "denied":
      return "This session may not change the goal.";
    case "invalid":
    case "unknown":
      return failure.code === "frame_invalid"
        ? "The Node refused this goal text. It must not be empty and must fit the limit."
        : "The Node could not change the goal.";
    case "offline":
      return "The Node did not answer, so the change may have applied. Try again to find out.";
    case "unavailable":
      return "This Session's executor does not take a goal.";
  }
};

const statusText = (change: ChangeState): string => {
  switch (change.status) {
    case "done":
      return DONE_TEXT[change.receipt.method];
    case "failed":
      return failureText(change);
    case "idle":
      return "";
    case "running":
      return "Saving the goal…";
  }
};

const GoalFault = ({
  fault,
  onReload,
}: {
  readonly fault: Fault;
  readonly onReload: () => void;
}) => (
  <div className="notice" data-state={fault} role="status">
    <p className="notice-title">{FAULT_TITLE[fault]}</p>
    <p>{FAULT_TEXT[fault]}</p>
    {fault === "offline" ? (
      <button onClick={onReload} type="button">
        Reload goal
      </button>
    ) : null}
  </div>
);

/** The text field and the button that sends it. It holds the draft, and a new mount starts from `initial`. */
const GoalEditor = ({
  action,
  busy,
  initial,
  onCancel,
  onSubmit,
}: {
  readonly action: string;
  readonly busy: boolean;
  readonly initial: string;
  readonly onCancel?: () => void;
  readonly onSubmit: (text: string) => void;
}) => {
  const id = useId();
  const [text, setText] = useState(initial);
  const [attempted, setAttempted] = useState(false);
  const problem = attempted ? goalProblem(text) : undefined;
  return (
    <form
      className="goal-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (goalProblem(text) === undefined) onSubmit(text);
      }}
    >
      <div className="goal-field">
        <label htmlFor={id}>Goal</label>
        <textarea
          aria-describedby={problem === undefined ? undefined : `${id}-error`}
          aria-invalid={problem !== undefined}
          disabled={busy}
          id={id}
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
          rows={5}
          value={text}
        />
        {problem === undefined ? null : (
          <p className="goal-error" id={`${id}-error`} role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="goal-actions">
        <button disabled={busy} type="submit">
          {action}
        </button>
        {onCancel === undefined ? null : (
          <button disabled={busy} onClick={onCancel} type="button">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
};

const ConfirmClear = ({
  busy,
  onClear,
  onKeep,
}: {
  readonly busy: boolean;
  readonly onClear: () => void;
  readonly onKeep: () => void;
}) => (
  <div
    aria-label="Confirm clearing the goal"
    className="goal-actions"
    role="group"
  >
    <p>Clear this goal?</p>
    <button disabled={busy} onClick={onClear} type="button">
      Confirm clear
    </button>
    <button disabled={busy} onClick={onKeep} type="button">
      Keep goal
    </button>
  </div>
);

const GoalActions = ({
  busy,
  onMode,
}: {
  readonly busy: boolean;
  readonly onMode: (mode: Mode) => void;
}) => (
  <div className="goal-actions">
    <button
      disabled={busy}
      onClick={() => {
        onMode("edit");
      }}
      type="button"
    >
      Edit goal
    </button>
    <button
      disabled={busy}
      onClick={() => {
        onMode("clear");
      }}
      type="button"
    >
      Clear goal
    </button>
  </div>
);

const ActiveGoal = ({
  busy,
  goal,
  mode,
  onChange,
  onMode,
}: {
  readonly busy: boolean;
  readonly goal: Goal;
  readonly mode: Mode;
  readonly onChange: (change: GoalChange) => void;
  readonly onMode: (mode: Mode) => void;
}) => {
  if (mode === "edit")
    return (
      <GoalEditor
        action="Update goal"
        busy={busy}
        initial={goal.text}
        onCancel={() => {
          onMode("view");
        }}
        onSubmit={(text) => {
          onChange(goalChange(goal, text));
        }}
      />
    );
  return (
    <>
      <p className="goal-text">{goal.text}</p>
      <Meta
        items={[
          ["Revision", goal.revision],
          ["Set", <Moment iso={goal.setAt} key="set" />],
        ]}
      />
      {mode === "clear" ? (
        <ConfirmClear
          busy={busy}
          onClear={() => {
            onChange({ expectedRevision: goal.revision, kind: "clear" });
          }}
          onKeep={() => {
            onMode("view");
          }}
        />
      ) : (
        <GoalActions busy={busy} onMode={onMode} />
      )}
    </>
  );
};

const Recovery = ({
  change,
  onReload,
  onRetry,
}: {
  readonly change: ChangeState;
  readonly onReload: () => void;
  readonly onRetry: () => void;
}) => {
  if (change.status !== "failed") return null;
  if (change.reason === "conflict")
    return (
      <button onClick={onReload} type="button">
        Reload goal
      </button>
    );
  return change.reason === "offline" ? (
    <button onClick={onRetry} type="button">
      Try again
    </button>
  ) : null;
};

/** What the goal screen needs to draw one Session's goal and the state of its change command. */
export type GoalViewProps = {
  readonly change: ChangeState;
  readonly goal: Loaded<ShownGoal>;
  readonly mode: Mode;
  readonly onChange: (change: GoalChange) => void;
  readonly onMode: (mode: Mode) => void;
  readonly onReload: () => void;
  readonly onRetry: () => void;
};

const Body = ({
  change,
  goal,
  mode,
  onChange,
  onMode,
  onReload,
}: GoalViewProps) => {
  if (goal.status === "loading") return <Loading what="goal" />;
  if (goal.status !== "ready")
    return <GoalFault fault={goal.status} onReload={onReload} />;
  const busy = change.status === "running";
  const shown = goal.value.goal;
  return shown === null ? (
    <>
      <p className="empty">No goal</p>
      <GoalEditor
        action="Set goal"
        busy={busy}
        initial=""
        onSubmit={(text) => {
          onChange(goalChange(shown, text));
        }}
      />
    </>
  ) : (
    <ActiveGoal
      busy={busy}
      goal={shown}
      mode={change.status === "done" ? "view" : mode}
      onChange={onChange}
      onMode={onMode}
    />
  );
};

/**
 * The Session's goal, or `No goal` and a field to set one, with the one status
 * line that words each change. It renders and nothing else: the caller holds
 * the goal read and the change command.
 */
export const GoalView = (props: GoalViewProps) => (
  <section className="goal">
    <h2>Goal</h2>
    <Body {...props} />
    <p
      aria-live="polite"
      className="goal-status"
      data-status={props.change.status}
      role="status"
    >
      {statusText(props.change)}
    </p>
    <Recovery
      change={props.change}
      onReload={props.onReload}
      onRetry={props.onRetry}
    />
  </section>
);

const SessionGoal = ({ sessionId }: { readonly sessionId: string }) => {
  const { change, goal, reload } = useGoal(sessionId);
  const [mode, setMode] = useState<Mode>("view");
  return (
    <GoalView
      change={change.state}
      goal={goal}
      mode={mode}
      onChange={(next) => {
        change.start(next);
      }}
      onMode={(next) => {
        change.reset();
        setMode(next);
      }}
      onReload={() => {
        change.reset();
        setMode("view");
        reload();
      }}
      onRetry={() => {
        change.retry();
      }}
    />
  );
};

/**
 * Shows a Session's goal and changes it: set when there is none, update to the
 * revision shown, clear after a confirm step. A different Session starts a new
 * read, so a goal never shows under another Session.
 */
export const GoalPanel = ({ sessionId }: { readonly sessionId: string }) => (
  <SessionGoal key={sessionId} sessionId={sessionId} />
);
