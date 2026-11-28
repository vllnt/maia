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
  buttonVariants,
  cn,
} from "@vllnt/ui";

import { ShellLink } from "../../navigation";
import { sectionHref } from "../../settings";

import { useCompact } from "./compact";
import { type PickerActions, PickerMenu } from "./menu";
import {
  type Changeable,
  type PickerChange,
  type PickerChoice,
  type PickerItem,
  type PickerOffer,
  type PickerPhase,
  pickerSections,
  sandboxExitOf,
  startProblemOf,
  summaryOf,
} from "./rules";
import { PickerSheet } from "./sheet";
import { PickerReadout } from "./trigger";

export type SessionPickerProps = PickerActions & {
  /** Which of model and effort a started Session lets the person change. */
  readonly changeable?: Changeable;
  readonly choice: PickerChoice;
  /** What to offer; absent shows the selection as text with nothing to switch. */
  readonly options?: PickerOffer;
  readonly phase: PickerPhase;
};

/**
 * Why a new Session cannot start on the chosen executor, beside the chip,
 * with the place to sign in: the send waits until it can start.
 */
const StartProblem = ({ problem }: { readonly problem: string }) => (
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

/**
 * The one control under the composer for what a Session runs on: machine,
 * executor, model, effort, permission and where it runs (this checkout or
 * a new worktree, with its base and branch), with a dropdown on a wide
 * window and a bottom drawer on a phone. The rules for what may change
 * live in `rules.ts`. Picking a host mode asks first (`SandboxExit`).
 */
export const SessionPicker = ({
  changeable,
  choice,
  onChange,
  onSwitch,
  options,
  phase,
}: SessionPickerProps) => {
  const compact = useCompact();
  const [held, setHeld] = useState<PickerChange>();
  const summary = summaryOf(choice, options, phase);
  if (options === undefined) return <PickerReadout summary={summary} />;
  const Panel = compact ? PickerSheet : PickerMenu;
  const problem = phase === "new" ? startProblemOf(choice, options) : undefined;
  const sections = pickerSections({ changeable, choice, options, phase });
  const exit = held === undefined ? undefined : sandboxExitOf(held, sections);
  const panel = (
    <Panel
      onChange={(change) => {
        if (sandboxExitOf(change, sections) === undefined) onChange(change);
        else setHeld(change);
      }}
      {...(onSwitch === undefined ? {} : { onSwitch })}
      sections={sections}
      summary={summary}
      {...(phase === "new" &&
      options.worktrees === true &&
      choice.checkout === "worktree"
        ? { worktree: choice }
        : {})}
    />
  );
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {panel}
      {problem === undefined ? null : <StartProblem problem={problem} />}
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
    </div>
  );
};
