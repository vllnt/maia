import { cn } from "@vllnt/ui";
import { CircleCheck, CircleMinus, CircleX } from "lucide-react";

import { AsciiSpinner } from "../../../ascii";
import type { CheckStatus } from "../..";
import { STATUS_TONE } from "../styles";

const GLYPH = {
  failed: CircleX,
  passed: CircleCheck,
  skipped: CircleMinus,
} as const;

/** Live states move: a check that waits to start, and one under way. */
const MOTION = { pending: "wait", running: "run" } as const;

/** Type sizes that fit each motion in the 14 px glyph box: one cell for run, three for wait. */
const SPINNER_SIZE = { pending: "text-[8px]", running: "text-[13px]" } as const;

const WORDS: Readonly<Record<CheckStatus, string>> = {
  failed: "Failed",
  passed: "Passed",
  pending: "Pending",
  running: "Running",
  skipped: "Skipped",
};

/** A check's status in its colour: a shaped glyph when settled, text motion while live, with the word for screen readers. */
export const StatusGlyph = ({
  className,
  status,
}: {
  readonly className?: string;
  readonly status: CheckStatus;
}) => {
  if (status === "pending" || status === "running")
    return (
      <span
        className={cn(
          "inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center",
          STATUS_TONE[status],
          className,
        )}
      >
        <AsciiSpinner
          className={SPINNER_SIZE[status]}
          label={WORDS[status]}
          motion={MOTION[status]}
        />
      </span>
    );
  const Glyph = GLYPH[status];
  return (
    <span
      className={cn("inline-flex shrink-0", STATUS_TONE[status], className)}
    >
      <Glyph aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
      <span className="sr-only">{WORDS[status]}</span>
    </span>
  );
};
