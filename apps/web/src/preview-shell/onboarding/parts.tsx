import { cn, CopyButton } from "@vllnt/ui";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";

import {
  ActionButton,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";

import type { Blocked, ReceiptLine, Run } from "./model";

/** A command for the person to run on the Node's machine, with a copy button. */
export const CommandLine = ({ command }: { readonly command: string }) => (
  <div className="flex min-w-0 items-center gap-x-2 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] py-1 pl-3 pr-1">
    <code
      className={cn(
        "min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono",
        META_TEXT,
        PRIMARY,
      )}
    >
      {command}
    </code>
    <CopyButton aria-label={`Copy ${command}`} value={command} />
  </div>
);

/**
 * What the browser cannot do yet: why, and the command that does it on the
 * machine.
 */
export const BlockedNote = ({
  blocked,
  title,
}: {
  readonly blocked: Blocked;
  readonly title: string;
}) => (
  <div className="space-y-2 px-4 py-3">
    <p className={cn("flex items-center gap-x-1.5", ROW_TEXT, PRIMARY)}>
      <Lock aria-hidden="true" className="size-3.5 shrink-0" />
      {title}
    </p>
    <p className={cn(META_TEXT, SECONDARY)}>{blocked.reason}</p>
    {blocked.command === undefined ? null : (
      <CommandLine command={blocked.command} />
    )}
  </div>
);

/** Placeholder rows while the Node answers. */
export const SkeletonRows = ({ count = 3 }: { readonly count?: number }) => (
  <ItemList>
    {Array.from({ length: count }, (_, index) => (
      <Item key={index}>
        <span className="sr-only">Loading</span>
        <span
          aria-hidden="true"
          className="block h-4 w-2/3 animate-pulse rounded-[var(--shell-rail-row-radius)] bg-[oklch(var(--shell-bubble-bg))]"
        />
      </Item>
    ))}
  </ItemList>
);

/** The receipts a confirmed command left, as a live status. */
export const Receipts = ({
  lines,
}: {
  readonly lines: readonly ReceiptLine[];
}) =>
  lines.length === 0 ? (
    <Notice live>The Node had nothing to change.</Notice>
  ) : (
    <div aria-live="polite" className="space-y-1" role="status">
      {lines.map(({ id, text }) => (
        <p className={cn(META_TEXT, SECONDARY)} key={id}>
          <span aria-hidden="true">✓ </span>
          {text}
          <span className={cn("ml-2 font-mono", MUTED)}>{id}</span>
        </p>
      ))}
    </div>
  );

/** A command's failure in the Node's words. */
export const RunFailure = ({ run }: { readonly run: Run<unknown> }) =>
  run.status === "failed" ? <Notice live>{run.text}</Notice> : null;

/** The step's own actions, then the way on: Skip and Continue. */
export const StepFooter = ({
  children,
  continueLabel = "Continue",
  onContinue,
  onSkip,
}: {
  readonly children?: ReactNode;
  readonly continueLabel?: string;
  readonly onContinue: () => void;
  readonly onSkip?: () => void;
}) => (
  <div className="flex flex-col-reverse gap-2 border-t border-[oklch(var(--shell-divider))] pt-4 sm:flex-row sm:items-center sm:justify-between">
    <div className="flex flex-wrap gap-2">{children}</div>
    <div className="flex gap-2 sm:justify-end">
      {onSkip === undefined ? null : (
        <ActionButton onClick={onSkip}>Skip for now</ActionButton>
      )}
      <ActionButton onClick={onContinue} primary>
        {continueLabel}
      </ActionButton>
    </div>
  </div>
);

/** A step's heading and purpose. */
export const StepHeading = ({
  lead,
  title,
}: {
  readonly lead: string;
  readonly title: string;
}) => (
  <header className="space-y-1">
    <h2 className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
      {title}
    </h2>
    <p className={cn(ROW_TEXT, SECONDARY)}>{lead}</p>
  </header>
);
