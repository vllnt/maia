import { useId } from "react";

import { cn } from "@vllnt/ui";

import { keepFieldKeys } from "./filter-field";
import type { PickerChange } from "./rules";
import {
  BRANCH_PREFIX,
  branchNameOf,
  branchOf,
  WORKTREE_BASE,
  type WorktreeChoice,
  worktreeProblem,
} from "./worktree";

const CAPTION =
  "block pb-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";

const BOX =
  "flex h-8 min-w-0 items-center rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] px-2 focus-within:ring-2 focus-within:ring-[oklch(var(--shell-text-secondary))]";

const INPUT =
  "h-full w-full min-w-0 bg-transparent font-mono text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:font-sans placeholder:text-[oklch(var(--shell-text-muted))]";

const NOTE = "text-[length:var(--shell-fs-meta)]";

const PREFIX =
  "shrink-0 font-mono text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-muted))]";

/** One labelled text field of the worktree, with an optional fixed prefix. */
const TextField = ({
  describedBy,
  id,
  label,
  onText,
  placeholder,
  prefix,
  value,
}: {
  readonly describedBy?: string;
  readonly id: string;
  readonly label: string;
  readonly onText: (text: string) => void;
  readonly placeholder: string;
  readonly prefix?: string;
  readonly value: string;
}) => (
  <div>
    <label className={CAPTION} htmlFor={id}>
      {label}
    </label>
    <div className={BOX}>
      {prefix === undefined ? null : (
        <span aria-hidden="true" className={PREFIX}>
          {prefix}
        </span>
      )}
      <input
        aria-describedby={describedBy}
        autoComplete="off"
        className={INPUT}
        id={id}
        onChange={(event) => {
          onText(event.target.value);
        }}
        onKeyDown={keepFieldKeys}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      />
    </div>
  </div>
);

/**
 * The new worktree's base and branch, under "Run in". The base defaults to
 * this checkout's `HEAD`; an empty branch lets the Node name it. Both follow
 * the protocol's own rules, and a value that breaks them says why.
 */
export const WorktreeFields = ({
  onChange,
  worktree,
}: {
  readonly onChange: (change: PickerChange) => void;
  readonly worktree: WorktreeChoice;
}) => {
  const id = useId();
  const problem = worktreeProblem(worktree);
  return (
    <div
      aria-label="New worktree"
      className="space-y-2 px-2 pb-2 pt-1"
      role="group"
    >
      <TextField
        id={`${id}-base`}
        label="Base"
        onText={(text) => {
          onChange({ kind: "baseRef", value: text });
        }}
        placeholder={`${WORKTREE_BASE}, this checkout's commit`}
        value={worktree.baseRef ?? ""}
      />
      <TextField
        describedBy={`${id}-note`}
        id={`${id}-branch`}
        label="Branch"
        onText={(text) => {
          onChange({ kind: "branch", value: branchOf(text) ?? "" });
        }}
        placeholder="the Node names it"
        prefix={BRANCH_PREFIX}
        value={branchNameOf(worktree.branch)}
      />
      <p
        className={cn(
          NOTE,
          problem === undefined
            ? "text-[oklch(var(--shell-text-muted))]"
            : "text-[oklch(var(--shell-status-failed))]",
        )}
        id={`${id}-note`}
        role={problem === undefined ? undefined : "alert"}
      >
        {problem ?? "The Node lists no branches yet: type the base."}
      </p>
    </div>
  );
};
