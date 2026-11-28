"use client";

import { useState } from "react";

import { editedText, type SessionGoal, stateLabelOf } from "./goal";
import { GoalMark } from "./goal-mark";

export type GoalBarProps = {
  readonly goal: SessionGoal;
  /** Saves the edited text; absent shows the goal as plain text, without "Edit". */
  readonly onEdit?: (text: string) => void;
};

const BAR =
  "flex min-h-9 shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-3 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] md:px-[var(--shell-header-pad-x)]";

const LINK =
  "shrink-0 rounded-md px-1.5 text-[oklch(var(--shell-text-secondary))] outline-none hover:text-[oklch(var(--shell-text-primary))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const focusAndSelect = (node: HTMLInputElement | null) => {
  node?.focus({ preventScroll: true });
  node?.select();
};

type GoalFormProps = {
  readonly goal: SessionGoal;
  readonly onClose: () => void;
  readonly onSave: (text: string) => void;
};

/** The goal text as a field. Enter saves; Escape leaves it unchanged. */
const GoalForm = ({ goal, onClose, onSave }: GoalFormProps) => {
  const [typed, setTyped] = useState(goal.text);
  return (
    <form
      aria-label="Edit the goal"
      className={BAR}
      onSubmit={(event) => {
        event.preventDefault();
        const next = editedText(goal.text, typed);
        if (next !== undefined) onSave(next);
        onClose();
      }}
    >
      <GoalMark column={goal.column} />
      <input
        aria-label="Goal"
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[oklch(var(--shell-text-primary))] outline-none"
        onChange={(event) => {
          setTyped(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        ref={focusAndSelect}
        type="text"
        value={typed}
      />
      <button className={LINK} type="submit">
        Save
      </button>
      <button className={LINK} onClick={onClose} type="button">
        Cancel
      </button>
    </form>
  );
};

/**
 * The goal a Session works on, pinned over its conversation in one line:
 * `Goal: <text> · <state> · Edit`. Edit turns the text into a field.
 */
export const GoalBar = ({ goal, onEdit }: GoalBarProps) => {
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <GoalForm
        goal={goal}
        onClose={() => {
          setEditing(false);
        }}
        onSave={(text) => {
          onEdit?.(text);
        }}
      />
    );
  return (
    <div aria-label="Goal" className={BAR} role="group">
      <GoalMark column={goal.column} />
      <span className="min-w-0 flex-1 truncate">
        <span className="text-[oklch(var(--shell-text-secondary))]">
          Goal:{" "}
        </span>
        <span className="text-[oklch(var(--shell-text-primary))]">
          {goal.text}
        </span>
      </span>
      <span className="shrink-0 text-[oklch(var(--shell-text-secondary))]">
        {stateLabelOf(goal.column)}
      </span>
      {onEdit === undefined ? null : (
        <button
          className={LINK}
          onClick={() => {
            setEditing(true);
          }}
          type="button"
        >
          Edit
        </button>
      )}
    </div>
  );
};
