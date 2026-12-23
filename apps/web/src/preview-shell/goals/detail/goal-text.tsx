"use client";

import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { cn } from "@vllnt/ui";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import { TONE_TEXT } from "../../settings";
import type { GoalOutcome } from "../items";
import { META } from "../items";
import { Refusal } from "../items";
import type { Goal } from "../model";
import { goalTextOf } from "../model";

import { HELD } from "./facts";

const BODY =
  "text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]";

/**
 * The text in the editor, the revision it opened on (compare-and-set),
 * whether a Save waits on the Node, and its refusal.
 */
type Editing = {
  readonly problem?: string;
  readonly revision?: string;
  readonly saving?: boolean;
  readonly text: string;
};

const BUTTON = cn(
  "h-8 rounded-[0.4375rem] px-3 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)]",
  TOUCH_TARGET,
  FOCUS,
);

/** Why Edit text waits: the detail's read at this revision has not come. */
const TEXT_LOADING = "Loading the task's text…";

type EditorProps = {
  readonly editing: Editing;
  readonly goal: Goal;
  readonly onDone: () => void;
  readonly onEdit: (editing: Editing) => void;
  readonly onSave: () => void;
};

/** The editor's warning once the task moved past the revision it opened on, with Reload once the page holds the newer text. */
const StaleHint = ({
  editing,
  goal,
  onEdit,
  onEscape,
}: Pick<EditorProps, "editing" | "goal" | "onEdit"> & {
  readonly onEscape: (event: KeyboardEvent) => void;
}) => {
  if (editing.revision === goal.revision) return null;
  // Reload waits for the newer text, and for a Save that waits on the Node.
  const loaded = goal.textLoaded !== false && editing.saving !== true;
  return (
    <p className={cn(META, TONE_TEXT["needs-you"])} role="status">
      This task changed since you started editing, so Save would be refused.{" "}
      <button
        aria-disabled={loaded ? undefined : true}
        className={cn(
          "rounded-[0.3125rem] underline underline-offset-2",
          TOUCH_TARGET,
          FOCUS,
          !loaded && HELD,
        )}
        onClick={() => {
          if (loaded)
            onEdit({ revision: goal.revision, text: goalTextOf(goal) });
        }}
        onKeyDown={onEscape}
        title={loaded ? undefined : TEXT_LOADING}
        type="button"
      >
        Reload it
      </button>
    </p>
  );
};

/**
 * Save and Cancel, then a line that says what the keys do; while a Save
 * waits, the line says why the text holds still, and Cancel reads Close:
 * it leaves the editor and the save runs on.
 */
const EditorButtons = ({
  noteId,
  onDone,
  onEscape,
  saving,
}: Pick<EditorProps, "onDone"> & {
  readonly noteId: string;
  readonly onEscape: (event: KeyboardEvent) => void;
  readonly saving: boolean;
}) => (
  <div className="flex flex-wrap items-center gap-2">
    <button
      aria-disabled={saving ? true : undefined}
      className={cn(
        BUTTON,
        "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))]",
        saving && HELD,
      )}
      onKeyDown={onEscape}
      type="submit"
    >
      {saving ? "Saving…" : "Save"}
    </button>
    <button
      className={cn(BUTTON, "text-[oklch(var(--shell-text-secondary))]")}
      onClick={onDone}
      onKeyDown={onEscape}
      type="button"
    >
      {saving ? "Close" : "Cancel"}
    </button>
    <span
      className={cn(META, "text-[oklch(var(--shell-text-muted))]")}
      id={noteId}
      role="status"
    >
      {saving
        ? "Saving… editing unlocks when the Node answers. Close leaves the save running."
        : "Mod+Enter saves, Esc cancels"}
    </span>
  </div>
);

/**
 * `E`: the task's whole text, its first line the title. Save sends it at
 * the revision the editor opened on; when the task changed since, the
 * editor says so and Reload takes the newer text (the Node would refuse).
 * The text holds while a Save waits, so its answer never drops a key.
 */
const TextEditor = ({ editing, goal, onDone, onEdit, onSave }: EditorProps) => {
  const field = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const saving = editing.saving === true;
  useEffect(() => {
    field.current?.focus();
  }, []);
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") onDone();
  };
  return (
    <form
      aria-label="Edit the task"
      className="flex flex-col gap-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) onSave();
      }}
    >
      <textarea
        aria-describedby={saving ? noteId : undefined}
        aria-label="Task text"
        className={cn(
          BODY,
          "min-h-40 w-full resize-y rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-3",
          FOCUS,
        )}
        onChange={(event) => {
          if (!saving) onEdit({ ...editing, text: event.target.value });
        }}
        onKeyDown={(event) => {
          handleEscape(event);
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!saving) onSave();
          }
        }}
        readOnly={saving}
        ref={field}
        value={editing.text}
      />
      <StaleHint
        editing={editing}
        goal={goal}
        onEdit={(next) => {
          onEdit(next);
          field.current?.focus();
        }}
        onEscape={handleEscape}
      />
      <Refusal text={editing.problem} />
      <EditorButtons
        noteId={noteId}
        onDone={onDone}
        onEscape={handleEscape}
        saving={saving}
      />
    </form>
  );
};

/**
 * The task's description and its Edit button (`E`), disabled while the
 * text loads or where the host cannot send the edit (`heldBy` names the
 * line that says why).
 */
const Description = ({
  buttonRef,
  goal,
  heldBy,
  onEdit,
}: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly goal: Goal;
  readonly heldBy?: string;
  readonly onEdit: () => void;
}) => {
  const loaded = goal.textLoaded !== false;
  const held = heldBy !== undefined || !loaded;
  return (
    <div className="flex flex-col items-start gap-y-2">
      {loaded ? null : <p className={META}>{TEXT_LOADING}</p>}
      {goal.description === "" ? null : (
        <p className={cn(BODY, "whitespace-pre-wrap break-words")}>
          {goal.description}
        </p>
      )}
      <button
        aria-describedby={heldBy}
        aria-disabled={held ? true : undefined}
        className={cn(
          BUTTON,
          "-ml-3 inline-flex items-center gap-x-2 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]",
          held && HELD,
        )}
        onClick={() => {
          if (!held) onEdit();
        }}
        ref={buttonRef}
        type="button"
      >
        <span>Edit text</span>
        <kbd
          aria-hidden="true"
          className="font-sans text-[oklch(var(--shell-text-muted))]"
        >
          E
        </kbd>
      </button>
    </div>
  );
};

/**
 * The open editor of the task on show (each task has its own detail), kept
 * while a Save waits. Each Save is one attempt of one open editor: its
 * answer closes that editor, or keeps the text with the reason, and an
 * answer to an attempt the editor no longer waits on (it closed, or opened
 * again since) leaves the open editor alone and hands a refusal to `onLate`.
 * Closing gives the focus back to Edit text, so the drawer's keys still
 * reach the task.
 */
export const useEditor = (
  goal: Goal | undefined,
  save: (editing: Editing, onOutcome: (outcome: GoalOutcome) => void) => void,
  onLate: (text: string) => void,
) => {
  const [editing, setEditing] = useState<Editing>();
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const attempts = useRef(0);
  const awaited = useRef<number>(undefined);
  useEffect(() => {
    if (editing === undefined && wasEditing.current)
      editButton.current?.focus();
    wasEditing.current = editing !== undefined;
  }, [editing]);
  return {
    close: () => {
      awaited.current = undefined;
      setEditing(undefined);
    },
    editButton,
    editing,
    open: () => {
      if (goal !== undefined)
        setEditing(
          (current) =>
            current ?? { revision: goal.revision, text: goalTextOf(goal) },
        );
    },
    save: (sent: Editing) => {
      attempts.current += 1;
      const attempt = attempts.current;
      awaited.current = attempt;
      setEditing({ ...sent, problem: undefined, saving: true });
      save(sent, (outcome) => {
        if (awaited.current !== attempt) {
          if (outcome.status === "failed") onLate(outcome.text);
          return;
        }
        awaited.current = undefined;
        setEditing(
          outcome.status === "failed"
            ? { ...sent, problem: outcome.text, saving: false }
            : undefined,
        );
      });
    },
    update: setEditing,
  };
};

/** The task's text: its description, or the editor while one is open. */
export const GoalText = ({
  editor: { close, editButton, editing, open, save, update },
  goal,
  heldBy,
}: {
  readonly editor: ReturnType<typeof useEditor>;
  readonly goal: Goal;
  readonly heldBy?: string;
}) =>
  editing === undefined ? (
    <Description
      buttonRef={editButton}
      goal={goal}
      heldBy={heldBy}
      onEdit={open}
    />
  ) : (
    <TextEditor
      editing={editing}
      goal={goal}
      onDone={close}
      onEdit={update}
      onSave={() => {
        save(editing);
      }}
    />
  );
