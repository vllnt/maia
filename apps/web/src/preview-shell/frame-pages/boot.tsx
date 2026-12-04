import { CopyButton } from "@vllnt/ui";

import type { ShellBoot } from "../frame";

const PANEL = "m-auto flex w-full max-w-md flex-col gap-y-3 px-6";
const LINE_TEXT =
  "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]";
const META =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";
const ACTION =
  "min-h-11 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-3 py-1.5 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))]";

/**
 * A shell's window whose Node could not start: why, in one sentence, Try
 * again, and the details a technical person may copy, folded away. The
 * shell installs and starts the Node itself; this page never asks the
 * person to run a command.
 */
export const BootPanel = ({
  boot: { details, line, onRetry },
}: {
  readonly boot: ShellBoot;
}) => (
  <div
    className="flex h-full bg-[oklch(var(--shell-canvas))]"
    data-testid="boot-panel"
  >
    <div className={PANEL}>
      <p className={LINE_TEXT} role="status">
        {line}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button className={ACTION} onClick={onRetry} type="button">
          Try again
        </button>
        <CopyButton label="Copy details" value={details} variant="button" />
      </div>
      <details className={META}>
        <summary className="cursor-pointer">Details</summary>
        <pre className="mt-2 whitespace-pre-wrap break-words font-mono">
          {details}
        </pre>
      </details>
    </div>
  </div>
);
