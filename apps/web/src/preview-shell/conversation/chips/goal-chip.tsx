"use client";

import type { GoalShowResult } from "@maiaos/protocol";
import { Alert, AlertDescription, Button, Textarea } from "@vllnt/ui";
import { Target } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

import { GOAL_CHIP, QUIET_CHIP, SHEET } from "./row";

const SHEET_BUTTON = "h-11 min-[1100px]:h-8";

type GoalSheetProps = {
  readonly busy: boolean;
  /** The goal as the Node holds it now, when it moved since the sheet opened. */
  readonly moved?: string;
  readonly onCancel: () => void;
  readonly onChange: (text: string) => void;
  readonly onRebase: () => void;
  readonly onSave: () => void;
  readonly problem?: string;
  readonly text: string;
  readonly title: string;
};

/**
 * Escape anywhere in the sheet closes it unchanged; Mod+Enter saves it,
 * except while the goal moved, when Save is not on offer.
 */
const keysOf =
  ({
    moved,
    onCancel,
    onSave,
  }: Pick<GoalSheetProps, "moved" | "onCancel" | "onSave">) =>
  (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (moved === undefined) onSave();
    }
  };

/**
 * The field takes the focus as the sheet opens, and again as it turns to
 * the goal that moved or back to the draft (its `key`), so the focus never
 * falls to the page when a button it sat on leaves.
 */
const focusOnOpen = (node: HTMLTextAreaElement | null) => {
  node?.focus({ preventScroll: true });
};

/** The goal as it stands now, after it moved since the sheet opened. */
const MovedGoal = ({ text }: { readonly text: string }) => (
  <div className="flex flex-col gap-y-1 text-[length:var(--shell-fs-row)]">
    <p className="m-0 text-[oklch(var(--shell-text-secondary))]">
      The goal is now:
    </p>
    <p
      className="m-0 whitespace-pre-wrap break-words"
      data-testid="current-goal"
    >
      {text}
    </p>
  </div>
);

/** Save, or Edit the current goal once it moved, then Cancel; each takes the sheet's keys. */
const SheetActions = ({
  busy,
  moved,
  onCancel,
  onKeys,
  onRebase,
}: Pick<GoalSheetProps, "busy" | "moved" | "onCancel" | "onRebase"> & {
  readonly onKeys: (event: KeyboardEvent<HTMLElement>) => void;
}) => (
  <div className="flex flex-wrap gap-2">
    {moved === undefined ? (
      <Button
        className={SHEET_BUTTON}
        disabled={busy}
        key="save"
        onKeyDown={onKeys}
        size="sm"
        type="submit"
      >
        Save goal
      </Button>
    ) : (
      <Button
        className={SHEET_BUTTON}
        disabled={busy}
        key="rebase"
        onClick={onRebase}
        onKeyDown={onKeys}
        size="sm"
        type="button"
      >
        Edit the current goal
      </Button>
    )}
    <Button
      className={SHEET_BUTTON}
      disabled={busy}
      onClick={onCancel}
      onKeyDown={onKeys}
      size="sm"
      type="button"
      variant="ghost"
    >
      Cancel
    </Button>
  </div>
);

/**
 * The goal's full text in a field, opening upward over the chips. Escape
 * and Cancel close it unchanged; Mod+Enter or Save sends it. When the goal
 * moved since it opened, it says so with the goal as it stands now, and
 * Save sends nothing over it until the person takes that one up.
 */
export const GoalSheet = (props: GoalSheetProps) => {
  const { busy, moved, onChange, onSave, problem } = props;
  const { text, title } = props;
  const keys = keysOf(props);
  return (
    <form
      aria-label={title}
      className={SHEET}
      data-sheet=""
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (moved === undefined) onSave();
      }}
    >
      <Textarea
        aria-label="Goal"
        className="max-h-40 min-h-16 resize-none text-[length:var(--shell-fs-body)]"
        disabled={busy}
        key={moved === undefined ? "draft" : "moved"}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={keys}
        ref={focusOnOpen}
        rows={3}
        value={text}
      />
      {problem === undefined ? null : (
        <Alert role="alert" variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      {moved === undefined ? null : <MovedGoal text={moved} />}
      <SheetActions {...props} onKeys={keys} />
    </form>
  );
};

/** The chip itself: the goal on one line, truncated, or a quiet "Set goal" for a Session with none. */
export const GoalChipFace = ({
  expanded,
  goal,
  onPress,
  ref,
}: {
  readonly expanded: boolean;
  readonly goal: GoalShowResult["goal"];
  readonly onPress: () => void;
  readonly ref?: Ref<HTMLButtonElement>;
}) => (
  <button
    aria-expanded={expanded}
    aria-label={goal === null ? "Set goal" : `Goal: ${goal.text}`}
    className={goal === null ? QUIET_CHIP : GOAL_CHIP}
    onClick={onPress}
    onKeyDown={(event) => {
      if (expanded && event.key === "Escape") {
        event.preventDefault();
        onPress();
      }
    }}
    ref={ref}
    title={goal?.text}
    type="button"
  >
    <Target
      aria-hidden="true"
      className="size-3.5 shrink-0"
      strokeWidth={1.5}
    />
    <span className="truncate">{goal === null ? "Set goal" : goal.text}</span>
  </button>
);
