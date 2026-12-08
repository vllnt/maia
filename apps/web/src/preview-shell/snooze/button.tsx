"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { AlarmClock, AlarmClockOff } from "lucide-react";

import { useShellNow } from "../frame";

import { snoozeChoicesOf, wakeWordsOf } from "./choices";
import { useCustomSnooze } from "./custom-dialog";
import { useSessionSnooze } from "./use-snooze";

const ITEM = "gap-x-2 text-[length:var(--shell-fs-row)]";

/** The Session the button acts on: its id, its title for the words, and until when the person snoozed it. */
export type SnoozeTarget = {
  readonly id: string;
  readonly snoozedUntil?: string;
  readonly title: string;
};

type Look = {
  /** The header's button look. */
  readonly className: string;
  readonly iconClassName: string;
};

type Snooze = NonNullable<ReturnType<typeof useSessionSnooze>>;

/** The clock and its menu: 1 hour, Tonight, Tomorrow, then Custom time. */
const SnoozeMenu = ({
  className,
  iconClassName,
  now,
  onCustom,
  onPick,
}: Look & {
  readonly now: string;
  readonly onCustom: () => void;
  readonly onPick: (until: string) => void;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        aria-label="Snooze"
        className={className}
        title="Snooze"
        type="button"
      >
        <AlarmClock
          aria-hidden="true"
          className={iconClassName}
          strokeWidth={1.5}
        />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      className="min-w-44 font-[family-name:var(--shell-font-sans)]"
    >
      {snoozeChoicesOf(now).map(({ label, until }) => (
        <DropdownMenuItem
          className={ITEM}
          key={label}
          onSelect={() => {
            onPick(until);
          }}
        >
          {label}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem className={ITEM} onSelect={onCustom}>
        Custom time…
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

/** The crossed-out clock of a snoozed Session: it ends the snooze. */
const WakeButton = ({
  className,
  iconClassName,
  session,
  snooze,
  until,
}: Look & {
  readonly session: SnoozeTarget;
  readonly snooze: Snooze;
  readonly until: string;
}) => (
  <button
    aria-label="Unsnooze"
    className={className}
    onClick={() => {
      snooze.wake(session);
    }}
    title={`Snoozed until ${wakeWordsOf(until)}`}
    type="button"
  >
    <AlarmClockOff
      aria-hidden="true"
      className={iconClassName}
      strokeWidth={1.5}
    />
  </button>
);

/**
 * The Session header's snooze: a clock that opens 1 hour, Tonight,
 * Tomorrow and Custom time, or, while the person snoozed the Session, a
 * crossed-out clock that ends the snooze. None where the source cannot.
 */
export const SnoozeButton = ({
  session,
  ...look
}: Look & { readonly session: SnoozeTarget }) => {
  const snooze = useSessionSnooze();
  const now = useShellNow();
  const custom = useCustomSnooze(session);
  const handleCustom = custom.open;
  if (snooze === undefined) return null;
  if (session.snoozedUntil !== undefined)
    return (
      <WakeButton
        {...look}
        session={session}
        snooze={snooze}
        until={session.snoozedUntil}
      />
    );
  return (
    <>
      <SnoozeMenu
        {...look}
        now={now}
        onCustom={handleCustom}
        onPick={(until) => {
          snooze.snooze(session, until);
        }}
      />
      {custom.dialog}
    </>
  );
};
