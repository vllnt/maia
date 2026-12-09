import { cn } from "@vllnt/ui";
import { ChevronDown, ShieldAlert } from "lucide-react";
import type { ComponentProps } from "react";

import { TOUCH_TARGET } from "../../../rows";
import { ExecutorIcon } from "../../executor-icon";
import { TONE_TEXT } from "../../settings";

import { chipLabelOf, metaOf, type PickerSummary } from "./rules";

const ROW = `inline-flex h-7 min-w-0 max-w-full shrink items-center max-md:group-data-[compact]/composer:justify-center gap-x-1.5 rounded-full px-2 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-secondary))] sm:max-w-[16rem] ${TOUCH_TARGET}`;

/** The words a screen reader reads for the chip: the model, effort and harness, and host authority when the Session runs with it. */
const spokenOf = (summary: PickerSummary): string =>
  [
    `${chipLabelOf(summary)}, ${summary.executor}`,
    summary.hostMode === undefined
      ? undefined
      : `on the host, ${summary.hostMode}`,
  ]
    .filter((part) => part !== undefined)
    .join(", ");

/**
 * The harness icon, the model and effort, and a mark while the Session runs
 * outside the Maia sandbox. A phone's one-line composer shows the icons
 * alone; the chip's name still says it all.
 */
const ChipFace = ({ summary }: { readonly summary: PickerSummary }) => (
  <>
    <ExecutorIcon decorative executorId={summary.executorId} size={14} />
    <span className="min-w-0 truncate max-md:group-data-[compact]/composer:hidden">
      {chipLabelOf(summary)}
    </span>
    {summary.hostMode === undefined ? null : (
      <ShieldAlert
        aria-hidden="true"
        className={`h-3.5 w-3.5 shrink-0 ${TONE_TEXT["needs-you"]}`}
        strokeWidth={1.5}
      />
    )}
  </>
);

/** The chip as plain text when the data offers nothing to switch. */
export const PickerReadout = ({
  summary,
}: {
  readonly summary: PickerSummary;
}) => (
  <p
    aria-label={`Runs on ${spokenOf(summary)}`}
    className={cn(ROW, "m-0")}
    title={spokenOf(summary)}
  >
    <ChipFace summary={summary} />
  </p>
);

/** The keys that open the picker at a column. */
const CHIP_HINT = "Alt M model · Alt E effort";

/**
 * The chip beside Send that opens the picker, `Opus · High`: the harness
 * icon, the model by name and the effort. Radix passes its trigger props
 * and ref in.
 */
export const PickerChip = ({
  className,
  summary,
  ...props
}: ComponentProps<"button"> & { readonly summary: PickerSummary }) => (
  <button
    aria-label={`${spokenOf(summary)}. Change model and effort`}
    className={cn(
      ROW,
      "cursor-pointer outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))]",
      className,
    )}
    title={`${metaOf(summary)} (${CHIP_HINT})`}
    type="button"
    {...props}
  >
    <ChipFace summary={summary} />
    <ChevronDown
      aria-hidden="true"
      className="h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
  </button>
);
