import { cn } from "@vllnt/ui";

import { TONE_TEXT } from "../..";
import { META_TEXT, MUTED } from "../..";
import type { Machine } from "../model";
import { usageParts } from "../model";
/**
 * CPU load per core, RAM used and disk used in one monospaced line.
 * A figure takes a status colour from 80% up; one the Node could
 * not read says `unknown`.
 */
export const UsageLine = ({
  className,
  machine,
}: {
  readonly className?: string;
  readonly machine: Machine;
}) => {
  const parts = usageParts(machine);
  return (
    <span
      aria-label={parts
        .map(({ figure, label }) => `${label} ${figure}`)
        .join(", ")}
      className={cn(
        "inline-flex flex-wrap gap-x-2 font-mono tabular-nums",
        META_TEXT,
        MUTED,
        className,
      )}
      role="group"
    >
      {parts.map(({ figure, id, label, tone }) => (
        <span aria-hidden="true" key={id}>
          {label} <span className={TONE_TEXT[tone]}>{figure}</span>
        </span>
      ))}
    </span>
  );
};
