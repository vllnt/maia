"use client";

import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  buttonVariants,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@vllnt/ui";

import { useCompact } from "../../frame";
import { ShellLink } from "../../navigation";
import { sectionHref } from "../../settings";

import { PickerChip, PickerReadout } from "./chip";
import type { PickerColumn } from "./field-keys";
import {
  type PickerActions,
  PickerPanel,
  type PickerPanelProps,
} from "./panel";
import {
  type Changeable,
  modelTakesEffort,
  type PickerChange,
  type PickerChoice,
  type PickerItem,
  type PickerOffer,
  type PickerPhase,
  pickerSections,
  type PickerSummary,
  sandboxExitOf,
  summaryOf,
} from "./rules";

export type SessionPickerProps = PickerActions & {
  /** The column the open picker stands at; absent while closed. */
  readonly at?: PickerColumn;
  /** Which of model and effort a started Session lets the person change. */
  readonly changeable?: Changeable;
  readonly choice: PickerChoice;
  /** Opens the picker at a column, or shuts it. */
  readonly onAt: (column?: PickerColumn) => void;
  /** What to offer; absent shows the selection as text with nothing to switch. */
  readonly options?: PickerOffer;
  readonly phase: PickerPhase;
};

/** The picker's name, on the popover and the sheet alike. */
const TITLE = "What this Session runs on";

/**
 * Why a new Session cannot start on the chosen executor, under the
 * composer, with the place to sign in: the send waits until it can start.
 */
export const StartProblem = ({ problem }: { readonly problem: string }) => (
  <p
    className="m-0 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--status-needs-you))]"
    role="status"
  >
    {`${problem}. Sending waits until it can start. `}
    <ShellLink
      className="underline underline-offset-2 hover:text-[oklch(var(--shell-text-primary))]"
      href={sectionHref("clis")}
    >
      Sign in
    </ShellLink>
  </p>
);

/** "Keep the sandbox": the filled, primary button, and the one on top of a phone's stacked footer. */
const KEEP = cn(buttonVariants(), "mt-0");

/** "Run as me": secondary and marked as the risky choice, under the safe one on a phone. */
const LEAVE = cn(
  buttonVariants({ variant: "outline" }),
  "mt-2 border-[oklch(var(--status-failed))] text-[oklch(var(--status-failed))] sm:mt-0",
);

/**
 * The deliberate step before a new Session leaves the Maia sandbox: what
 * host authority means, and a confirm. Cancel keeps the sandbox, and it
 * leads: the filled button that takes the focus.
 */
const SandboxExit = ({
  executor,
  item,
  onCancel,
  onConfirm,
}: {
  readonly executor: string;
  readonly item?: PickerItem;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) => (
  <AlertDialog
    onOpenChange={(open) => {
      if (!open) onCancel();
    }}
    open={item !== undefined}
  >
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Leave the Maia sandbox?</AlertDialogTitle>
        <AlertDialogDescription>
          {`With ${item?.label ?? "this mode"}, ${executor} runs as you on this machine, outside the sandbox: it can read and change any file you can and run commands with your accounts. This applies to the new Session only, and the picker marks it until you send.`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {/* The safe choice leads: the filled button, last here so a phone's stacked footer puts it on top. */}
      <AlertDialogFooter>
        <AlertDialogAction className={LEAVE} onClick={onConfirm}>
          Run as me
        </AlertDialogAction>
        <AlertDialogCancel className={KEEP}>Keep the sandbox</AlertDialogCancel>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

type ShellProps = {
  readonly at?: PickerColumn;
  readonly onAt: (column?: PickerColumn) => void;
  readonly panel: Omit<PickerPanelProps, "at" | "focusOnOpen" | "onClose">;
  readonly summary: PickerSummary;
};

/** The picker on a wide window: a popover over the chip, the columns side by side. */
const PickerPopover = ({ at, onAt, panel, summary }: ShellProps) => (
  <Popover
    onOpenChange={(open) => {
      onAt(open ? (at ?? "model") : undefined);
    }}
    open={at !== undefined}
  >
    <PopoverTrigger asChild>
      <PickerChip summary={summary} />
    </PopoverTrigger>
    <PopoverContent
      align="end"
      aria-label={TITLE}
      className="w-[min(40rem,calc(100vw-2rem))] p-0"
      onOpenAutoFocus={(event) => {
        // The panel puts the focus in the column it opens at.
        event.preventDefault();
      }}
      side="top"
    >
      {at === undefined ? null : (
        <PickerPanel
          {...panel}
          at={at}
          focusOnOpen
          onClose={() => {
            onAt();
          }}
        />
      )}
    </PopoverContent>
  </Popover>
);

/** The picker on a phone: the same columns stacked in a bottom sheet, which Done closes. */
const PickerSheet = ({ at, onAt, panel, summary }: ShellProps) => {
  const [tapped, setTapped] = useState(false);
  return (
    <Sheet
      onOpenChange={(open) => {
        setTapped(open);
        onAt(open ? (at ?? "model") : undefined);
      }}
      open={at !== undefined}
    >
      <SheetTrigger asChild>
        <PickerChip summary={summary} />
      </SheetTrigger>
      <SheetContent
        className="flex max-h-[calc(100dvh-3rem)] flex-col gap-0 rounded-t-xl p-0"
        closeButton={false}
        initialFocus="none"
        side="bottom"
      >
        <SheetTitle className="px-4 py-3">{TITLE}</SheetTitle>
        <SheetDescription className="sr-only">
          Choose the harness, model and effort, and how and where it runs.
        </SheetDescription>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {at === undefined ? null : (
            <PickerPanel
              {...panel}
              at={at}
              focusOnOpen={!tapped}
              onClose={() => {
                setTapped(false);
                onAt();
              }}
            />
          )}
        </div>
        <div className="p-4 pt-2">
          <SheetClose asChild>
            <Button className="w-full" variant="outline">
              Done
            </Button>
          </SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  );
};

/**
 * The chip beside Send for what a Session runs on and the
 * one picker it opens: a popover on a wide window and a bottom sheet on a
 * phone, with the harness, model and effort as columns and access and
 * where it runs in the footer. The rules for what may change live in
 * `rules.ts`. Picking a host mode asks first (`SandboxExit`).
 */
export const SessionPicker = ({
  at,
  changeable,
  choice,
  onAt,
  onChange,
  onSwitch,
  options,
  phase,
}: SessionPickerProps) => {
  const compact = useCompact();
  const [held, setHeld] = useState<PickerChange>();
  const summary = summaryOf(choice, options);
  if (options === undefined) return <PickerReadout summary={summary} />;
  const Shell = compact ? PickerSheet : PickerPopover;
  const sections = pickerSections({ changeable, choice, options, phase });
  const exit = held === undefined ? undefined : sandboxExitOf(held, sections);
  return (
    <>
      <Shell
        {...(at === undefined ? {} : { at })}
        onAt={onAt}
        panel={{
          modelTakesEffort: (model) =>
            modelTakesEffort(choice.executor, options, model),
          onChange: (change) => {
            if (sandboxExitOf(change, sections) === undefined) onChange(change);
            else setHeld(change);
          },
          ...(onSwitch === undefined ? {} : { onSwitch }),
          sections,
          started: phase === "started",
          summary,
          ...(phase === "new" &&
          options.worktrees === true &&
          choice.checkout === "worktree"
            ? { worktree: choice }
            : {}),
        }}
        summary={summary}
      />
      <SandboxExit
        executor={summary.executor}
        {...(exit === undefined ? {} : { item: exit })}
        onCancel={() => {
          setHeld(undefined);
        }}
        onConfirm={() => {
          if (held !== undefined) onChange(held);
          setHeld(undefined);
        }}
      />
    </>
  );
};
