"use client";

import { cn, Tabs, TabsList, TabsTrigger } from "@vllnt/ui";
import { CircleDashed } from "lucide-react";
import type { ReactNode } from "react";

import {
  ActionButton,
  Chip,
  ConfirmDialog,
  Item,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  TAB,
  TONE_TEXT,
} from "../settings";

import {
  type Badge,
  type FlowControls,
  type FlowState,
  type Level,
  LEVELS,
  type Missing,
} from "./model";

/** A status in words with its colour; colour never stands alone. */
export const StatusChip = ({ badge }: { readonly badge: Badge }) => (
  <Chip tone={badge.tone}>{badge.text}</Chip>
);

/** The words for what the Node lacks: what the part would show, not available yet. */
export const MissingText = ({ missing }: { readonly missing: Missing }) => (
  <>
    <span className={cn("flex items-center gap-x-1.5", ROW_TEXT, MUTED)}>
      <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" />
      {missing.text}
    </span>
    <span className={cn("mt-0.5 block", META_TEXT, MUTED)}>
      Not available yet.
    </span>
  </>
);

/** A row of a Block the Node cannot fill yet. */
export const MissingRow = ({ missing }: { readonly missing: Missing }) => (
  <Item>
    <MissingText missing={missing} />
  </Item>
);

/**
 * The level switcher: You, Workspace, Project and Agent, broad to specific.
 * Below `sm` each tab takes its short word.
 */
export const LevelTabs = ({
  label,
  level,
  onLevel,
}: {
  readonly label: string;
  readonly level: Level;
  readonly onLevel: (level: Level) => void;
}) => (
  <Tabs
    onValueChange={(value) => {
      const next = LEVELS.find(({ id }) => id === value);
      if (next !== undefined) onLevel(next.id);
    }}
    value={level}
  >
    <TabsList
      aria-label={label}
      className="h-auto flex-wrap bg-transparent p-0"
    >
      {LEVELS.map(({ id, label: name, short }) => (
        <TabsTrigger className={TAB} key={id} value={id}>
          <span className="sm:hidden">{short}</span>
          <span className="hidden sm:inline">{name}</span>
        </TabsTrigger>
      ))}
    </TabsList>
  </Tabs>
);

/** A labelled native select over named entries, for the Project and Agent pickers. */
export const Picker = ({
  className,
  entries,
  label,
  onPick,
  value,
}: {
  readonly className: string;
  readonly entries: readonly { readonly id: string; readonly name: string }[];
  readonly label: string;
  readonly onPick: (id: string) => void;
  readonly value?: string;
}) => (
  <label
    className={cn("inline-flex items-center gap-x-2", ROW_TEXT, SECONDARY)}
  >
    <span>{label}</span>
    <select
      className={className}
      disabled={entries.length === 0}
      onChange={(event) => {
        onPick(event.target.value);
      }}
      value={value ?? ""}
    >
      {entries.length === 0 ? <option value="">None</option> : null}
      {entries.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  </label>
);

const BUSY: Partial<Record<FlowState["step"], string>> = {
  confirming: "Confirming…",
  previewing: "Asking the Node…",
};

/** Under a flow's row: the receipt, the Node's refusal, or the conflict that blocks a confirm. */
const Outcome = ({
  onCancel,
  state,
}: {
  readonly onCancel: () => void;
  readonly state: FlowState;
}) => {
  if (state.step === "done")
    return (
      <p className={cn("mt-2", META_TEXT, SECONDARY)} role="status">
        {state.text}
      </p>
    );
  if (state.step === "failed")
    return (
      <p className={cn("mt-2", META_TEXT, TONE_TEXT.failed)} role="alert">
        {state.text}
      </p>
    );
  if (state.step === "review" && state.review.blocked !== undefined)
    return (
      <div className="mt-2 flex flex-col gap-y-2 sm:flex-row sm:items-center sm:gap-x-3">
        <p className={cn("min-w-0", META_TEXT, TONE_TEXT.failed)} role="alert">
          {state.review.blocked}
        </p>
        <ActionButton onClick={onCancel}>Dismiss</ActionButton>
      </div>
    );
  return null;
};

/**
 * A preview → confirm → receipt change as one row: what it does and its
 * button. The button asks the Node for a preview; the dialog repeats it,
 * and nothing changes until the person confirms. A preview with a conflict
 * opens no dialog: the row says what blocks it.
 */
export const FlowRow = ({
  controls: { onAsk, onCancel, onConfirm, state },
  detail,
  disabled,
  label,
}: {
  readonly controls: FlowControls;
  readonly detail: ReactNode;
  /** What keeps the person from asking for the change now; absent when nothing does. */
  readonly disabled?: string;
  readonly label: string;
}) => {
  const busy = BUSY[state.step];
  const review = state.step === "review" ? state.review : undefined;
  return (
    <Item>
      <div className="flex flex-col gap-y-2 sm:flex-row sm:items-center sm:justify-between sm:gap-x-4">
        <div className={cn("min-w-0", ROW_TEXT, PRIMARY)}>
          {detail}
          {disabled === undefined ? null : (
            <p className={cn("mt-0.5", META_TEXT, MUTED)}>{disabled}</p>
          )}
        </div>
        <ActionButton
          disabled={busy !== undefined || disabled !== undefined}
          onClick={onAsk}
        >
          {busy ?? label}
        </ActionButton>
      </div>
      <Outcome onCancel={onCancel} state={state} />
      <ConfirmDialog
        confirm={review?.confirm ?? label}
        description={review?.description ?? ""}
        onConfirm={onConfirm}
        onOpenChange={(open) => {
          if (!open) onCancel();
        }}
        open={review !== undefined && review.blocked === undefined}
        title={review?.title ?? label}
      />
    </Item>
  );
};
