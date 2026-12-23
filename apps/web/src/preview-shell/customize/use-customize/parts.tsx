"use client";

import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { STATE_WORDS } from "../../../words";
import type { Change } from "../document";

export const TEXT =
  "text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";

export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

export const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]";

export const FOCUS =
  "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";

export const FIELD = cn(
  "h-8 min-w-0 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-2 text-[oklch(var(--shell-text-primary))] dark:[color-scheme:dark]",
  TEXT,
  FOCUS,
);

export const BUTTON = cn(
  "inline-flex h-8 shrink-0 items-center justify-center gap-x-1.5 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-40 disabled:hover:bg-transparent",
  TEXT,
  FOCUS,
);

export const BUTTON_ON =
  "border-[oklch(var(--shell-text-primary))] bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary))]";

export const ICON_BUTTON = cn(BUTTON, "w-8 px-0");

export const ROW =
  "flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-1.5";

const SURFACE =
  "divide-y divide-[oklch(var(--shell-divider))] overflow-hidden rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))]";

export const NAMES = {
  agents: "Agents",
  amber: "Amber",
  blue: "Blue",
  comfortable: "Comfortable",
  compact: "Compact",
  done: STATE_WORDS.finished,
  failed: STATE_WORDS.failed,
  goals: "Tasks",
  green: "Green",
  grey: "Grey",
  idle: STATE_WORDS.ready,
  inbox: "Inbox",
  mono: "Mono",
  "needs-you": "Needs you",
  needsYou: "Needs you",
  orange: "Orange",
  pink: "Pink",
  rail: "Sidebar, top",
  "rail-foot": "Sidebar, bottom",
  red: "Red",
  round: "Round",
  routines: "Routines",
  running: STATE_WORDS.working,
  sans: "Sans",
  soft: "Soft",
  square: "Square",
  teal: "Teal",
  unread: "Unread",
  violet: "Violet",
} as const;

export type Stage = (changes: readonly Change[]) => void;

export const Group = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => (
  <section className="flex flex-col gap-y-1.5">
    <h3 className={CAPS}>{title}</h3>
    <div className={SURFACE}>{children}</div>
  </section>
);

/** One choice from a short list, as pressed buttons: the pressed one is the document's value. */
export const Choice = <TValue extends keyof typeof NAMES>({
  label,
  onPick,
  options,
  value,
}: {
  readonly label: string;
  readonly onPick: (value: TValue) => void;
  readonly options: readonly TValue[];
  readonly value: TValue;
}) => (
  <div className={ROW}>
    <span className={cn(TEXT, "min-w-0 flex-1")}>{label}</span>
    <span aria-label={label} className="flex gap-x-1" role="group">
      {options.map((option) => (
        <button
          aria-pressed={option === value}
          className={cn(BUTTON, option === value && BUTTON_ON)}
          key={option}
          onClick={() => {
            onPick(option);
          }}
          type="button"
        >
          {NAMES[option]}
        </button>
      ))}
    </span>
  </div>
);

export const Pick = <TValue extends keyof typeof NAMES>({
  label,
  onPick,
  options,
  value,
}: {
  readonly label: string;
  readonly onPick: (value: TValue) => void;
  readonly options: readonly TValue[];
  readonly value: TValue;
}) => (
  <select
    aria-label={label}
    className={FIELD}
    onChange={(event) => {
      const picked = options.find((option) => option === event.target.value);
      if (picked !== undefined) onPick(picked);
    }}
    value={value}
  >
    {options.map((option) => (
      <option key={option} value={option}>
        {NAMES[option]}
      </option>
    ))}
  </select>
);
