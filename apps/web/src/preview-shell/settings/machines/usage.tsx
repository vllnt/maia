import { cn } from "@vllnt/ui";

import type { Machine } from "./model";
import { usageParts } from "./view";

import { TONE_TEXT } from "..";
import { META_TEXT, MUTED } from "..";
/**
 * CPU, RAM and disk in one monospaced line: `CPU 42% · RAM 61% · Disk 38%`.
 * A figure takes a status colour from 80% up; one the Node could
 * not read says `unknown`.
 */
export const UsageLine = ({
  className,
  machine,
}: {
  readonly className?: string;
  readonly machine: Machine;
}) => (
  <span
    aria-label={usageParts(machine)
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
    {usageParts(machine).map(({ figure, id, label, tone }) => (
      <span aria-hidden="true" key={id}>
        {label} <span className={TONE_TEXT[tone]}>{figure}</span>
      </span>
    ))}
  </span>
);
