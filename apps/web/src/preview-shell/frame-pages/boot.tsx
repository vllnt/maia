import { cn } from "@vllnt/ui";

import type { BootLine, ShellBoot } from "../frame";
import { CommandLine } from "../onboarding";

const PANEL = "m-auto flex w-full max-w-md flex-col gap-y-3 px-6";
const TITLE =
  "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]";
const LINE =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";
const ACTION =
  "self-start rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-3 py-1.5 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))]";

const Lines = ({ steps }: { readonly steps: readonly BootLine[] }) => (
  <ol className="flex flex-col gap-y-2">
    {steps.map(({ command, does }) => (
      <li className="flex flex-col gap-y-1" key={command}>
        <CommandLine command={command} />
        <span className={LINE}>{does}</span>
      </li>
    ))}
  </ol>
);

/** The lines that start a Node: one to read first, the lines to copy, and more folded under them. */
const BootLines = ({
  action,
}: {
  readonly action: NonNullable<ShellBoot["action"]>;
}) => (
  <>
    {action.lead === undefined ? null : <p className={LINE}>{action.lead}</p>}
    <Lines steps={action.steps} />
    {action.note === undefined ? null : <p className={LINE}>{action.note}</p>}
    {action.fold === undefined ? null : (
      <details className={cn(LINE, "flex flex-col gap-y-2")}>
        <summary className="cursor-pointer">{action.fold.label}</summary>
        <Lines steps={action.fold.steps} />
      </details>
    )}
  </>
);

/**
 * A shell's window with no Node yet: why, the lines that start one, and
 * Retry. The shell picks the lines by what it offers; this page shows them
 * as given.
 */
export const BootPanel = ({
  boot: { action, line, onRetry, title },
}: {
  readonly boot: ShellBoot;
}) => (
  <div
    className="flex h-full bg-[oklch(var(--shell-canvas))]"
    data-testid="boot-panel"
  >
    <div className={PANEL}>
      <h1 className={TITLE}>{title}</h1>
      <p className={LINE} role="status">
        {line}
      </p>
      {action === undefined ? null : <BootLines action={action} />}
      <button className={ACTION} onClick={onRetry} type="button">
        Retry
      </button>
    </div>
  </div>
);
