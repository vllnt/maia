"use client";

import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "@vllnt/ui";
import { Plus } from "lucide-react";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import type { GoalPriority } from "../model";

import type { GoalDraft, GoalOutcome } from "./store";
import { CONTROL, PrioritySelect } from "./toolbar";

type LineDraft = Pick<GoalDraft, "priority" | "text">;

const EMPTY_DRAFT: LineDraft = { priority: "normal", text: "" };

/** The create line's button: the task skips Triage, straight into the Backlog. */
const BacklogButton = ({
  onPress,
}: {
  readonly onPress: (event: { preventDefault: () => void }) => void;
}) => (
  <button
    className={cn(CONTROL, "text-[oklch(var(--shell-text-primary))]", FOCUS)}
    onClick={onPress}
    type="button"
  >
    Add to backlog
  </button>
);

type AddTask = (
  draft: GoalDraft,
  onOutcome: (outcome: GoalOutcome) => void,
) => void;

/** The draft the last create went out for, with its submission. */
type Submitted = {
  readonly draft: LineDraft;
  readonly submission: object;
  readonly triage: boolean;
};

/**
 * The create line's draft. One task files at a time; the line clears once
 * the Node filed it, unless the person already wrote the next, and keeps
 * its text on a refusal. A draft keeps its submission across its retries;
 * an edit, or a new draft of the same words, gets a new one.
 */
const useNewTask = (onAdd: AddTask) => {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const filing = useRef(false);
  const submitted = useRef<Submitted>(undefined);
  return {
    add: (triage: boolean) => (event: { preventDefault: () => void }) => {
      event.preventDefault();
      if (draft.text.trim() === "" || filing.current) return;
      filing.current = true;
      const kept = submitted.current;
      const submission =
        kept?.draft === draft && kept.triage === triage ? kept.submission : {};
      submitted.current = { draft, submission, triage };
      onAdd({ ...draft, submission, triage }, ({ status }) => {
        filing.current = false;
        if (status === "failed") return;
        submitted.current = undefined;
        setDraft((current) => (current === draft ? EMPTY_DRAFT : current));
      });
    },
    draft,
    setPriority: (priority: GoalPriority) => {
      setDraft((current) => ({ ...current, priority }));
    },
    setText: (text: string) => {
      setDraft((current) => ({ ...current, text }));
    },
  };
};

/**
 * The "New task" line (`C`): the title, then its priority; Enter files it
 * in Triage, Mod+Enter or the button straight into the Backlog, Escape
 * leaves it; a refusal shows under it (`useNewTask`).
 */
export const QuickAdd = ({
  focusOnMount = false,
  inputRef,
  onAdd,
}: {
  /** Focus the line once it shows: the person asked for a new task. */
  readonly focusOnMount?: boolean;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onAdd: AddTask;
}) => {
  const { add, draft, setPriority, setText } = useNewTask(onAdd);
  useEffect(() => {
    if (focusOnMount) inputRef?.current?.focus();
  }, [focusOnMount, inputRef]);
  return (
    <form
      className="flex min-h-9 flex-wrap items-center gap-2 rounded-[var(--shell-rail-row-radius)] border border-dashed border-[oklch(var(--shell-composer-border))] px-[var(--shell-thread-row-pad-x)] py-1 focus-within:border-solid focus-within:bg-[oklch(var(--shell-composer-bg))] focus-within:ring-1 focus-within:ring-ring"
      onSubmit={add(true)}
    >
      <Plus
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-secondary))]"
        strokeWidth={1.5}
      />
      <input
        aria-label="New task"
        className={cn(
          "min-w-0 flex-1 basis-40 bg-transparent text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-text-placeholder))]",
          TOUCH_TARGET,
        )}
        maxLength={120}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setText("");
            event.currentTarget.blur();
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing)
            add(!(event.metaKey || event.ctrlKey))(event);
        }}
        placeholder="New task, Enter for Triage"
        ref={inputRef}
        value={draft.text}
      />
      <PrioritySelect
        label="New task priority"
        onChange={setPriority}
        value={draft.priority}
      />
      <BacklogButton onPress={add(false)} />
    </form>
  );
};
