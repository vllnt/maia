import { cn } from "@vllnt/ui";
import { ChevronDown, Monitor } from "lucide-react";
import type { ComponentProps } from "react";

import { ExecutorIcon } from "../../executor-icon";

import { chipTextOf, metaOf, type PickerSummary } from "./rules";

const ROW =
  "inline-flex h-[var(--shell-picker-h)] min-w-0 max-w-full items-center gap-x-1.5 rounded-md text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";

/** The machine, executor, model and effort as the picker row reads them. */
const Summary = ({ summary }: { readonly summary: PickerSummary }) => (
  <>
    {summary.machine === undefined ? null : (
      <>
        <Monitor
          aria-hidden="true"
          className="h-[var(--shell-picker-icon)] w-[var(--shell-picker-icon)] shrink-0 text-[oklch(var(--shell-text-muted))]"
          strokeWidth={1.5}
        />
        <span className="min-w-0 max-w-[7rem] truncate text-[oklch(var(--shell-text-secondary))]">
          {summary.machine}
        </span>
        <span
          aria-hidden="true"
          className="shrink-0 text-[oklch(var(--shell-text-muted))]"
        >
          ·
        </span>
      </>
    )}
    <ExecutorIcon decorative executorId={summary.executorId} size={14} />
    <span className="shrink-0 text-[oklch(var(--shell-text-secondary))]">
      {summary.executor}
    </span>
    {summary.model === undefined ? null : (
      <span className="min-w-0 truncate font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
        {summary.model}
      </span>
    )}
    {summary.effort === undefined ? null : (
      <span className="shrink-0 text-[oklch(var(--shell-text-muted))]">
        {summary.effort}
      </span>
    )}
    {summary.hostMode === undefined ? null : (
      <span
        className="shrink-0 rounded-sm border border-[oklch(var(--status-needs-you)/0.5)] px-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-needs-you))]"
        title={`${summary.hostMode}: runs as you on this machine, outside the Maia sandbox`}
      >
        {`On the host · ${summary.hostMode}`}
      </span>
    )}
    {summary.sandboxed === true ? <Muted>sandbox</Muted> : null}
    {summary.runIn === undefined ? null : <Muted>{summary.runIn}</Muted>}
  </>
);

/** One more choice of a new Session, after a separator dot. */
const Muted = ({ children }: { readonly children: string }) => (
  <>
    <span
      aria-hidden="true"
      className="shrink-0 text-[oklch(var(--shell-text-muted))]"
    >
      ·
    </span>
    <span className="min-w-0 max-w-[9rem] truncate text-[oklch(var(--shell-text-muted))]">
      {children}
    </span>
  </>
);

/** The picker as plain text when the data offers nothing to switch. */
export const PickerReadout = ({
  summary,
}: {
  readonly summary: PickerSummary;
}) => (
  <p
    aria-label={`Runs on ${metaOf(summary)}`}
    className={cn(ROW, "m-0 px-1.5")}
  >
    <Summary summary={summary} />
  </p>
);

/** The keys that step each field without opening the picker. */
const FIELD_HINT =
  "Alt X executor · Alt M model · Alt E effort · Alt P permission · Alt W run in · Alt H machine; with Shift, back";

/** The button that opens the picker's dropdown or drawer; Radix passes its trigger props and ref in. */
export const PickerTrigger = ({
  className,
  summary,
  ...props
}: ComponentProps<"button"> & { readonly summary: PickerSummary }) => (
  <button
    aria-label={`Runs on ${chipTextOf(summary)}. Change machine, executor, model or effort`}
    className={cn(
      ROW,
      "cursor-pointer px-1.5 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))]",
      className,
    )}
    title={FIELD_HINT}
    type="button"
    {...props}
  >
    <Summary summary={summary} />
    <ChevronDown
      aria-hidden="true"
      className="h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
  </button>
);
