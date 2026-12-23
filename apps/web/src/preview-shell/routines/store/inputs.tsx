"use client";

import { type ReactNode, useId } from "react";

import { cn } from "@vllnt/ui";

import {
  FOCUS,
  INPUT,
  META_TEXT,
  MUTED,
  SECONDARY,
  SELECT,
} from "../../settings";
import type { RoutineDraft } from "../model";

export type Named = { readonly id: string; readonly name: string };

export const LABEL = cn(META_TEXT, "font-[var(--shell-fw-medium)]", SECONDARY);

export const FIELD_INPUT = cn(INPUT, "w-full border");

export const FIELD_SELECT = cn(SELECT, "w-full");

export const ROW = "flex flex-col gap-3 sm:flex-row";

const CHECK = cn("size-4 accent-[oklch(var(--shell-text-primary))]", FOCUS);

/** A labelled control, with an optional line under it. */
export const Labelled = ({
  children,
  hint,
  label,
}: {
  readonly children: (id: string) => ReactNode;
  readonly hint?: string;
  readonly label: string;
}) => {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-y-1.5">
      <label className={LABEL} htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint === undefined ? null : (
        <span className={cn(META_TEXT, MUTED)}>{hint}</span>
      )}
    </div>
  );
};

export type Edit = {
  readonly draft: RoutineDraft;
  readonly onChange: (draft: RoutineDraft) => void;
};

/** The draft's text fields, each typed as is until the live shell builds the request. */
type TextField =
  | "at"
  | "cron"
  | "event"
  | "everyMinutes"
  | "name"
  | "precheck"
  | "precheckSeconds"
  | "startsAt"
  | "timezone";

/** One text field of the draft, with its label. */
export const DraftInput = ({
  draft,
  field,
  hint,
  label,
  mono = false,
  onChange,
  placeholder,
  type = "text",
}: Edit & {
  readonly field: TextField;
  readonly hint?: string;
  readonly label: string;
  readonly mono?: boolean;
  readonly placeholder?: string;
  readonly type?: "datetime-local" | "number" | "text";
}) => (
  <Labelled label={label} {...(hint === undefined ? {} : { hint })}>
    {(id) => (
      <input
        className={cn(FIELD_INPUT, mono && "font-mono")}
        id={id}
        {...(type === "number" ? { inputMode: "numeric", min: 1 } : {})}
        onChange={(event) => {
          onChange({ ...draft, [field]: event.target.value });
        }}
        {...(placeholder === undefined ? {} : { placeholder })}
        spellCheck={false}
        type={type}
        value={draft[field]}
      />
    )}
  </Labelled>
);

/** A checkbox with its words beside it. */
export const Check = ({
  checked,
  label,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
}) => (
  <label className={cn(META_TEXT, SECONDARY, "flex items-center gap-x-2")}>
    <input
      checked={checked}
      className={CHECK}
      onChange={(event) => {
        onChange(event.target.checked);
      }}
      type="checkbox"
    />
    <span>{label}</span>
  </label>
);
