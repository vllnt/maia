import type { StatusTone } from "@maiaos/client-core/status-tone";
import { cn } from "@vllnt/ui";

import { META_TEXT, PRIMARY, TONE_TEXT } from "../..";

import type { MeterView } from "./view";

export type MeterSegment = {
  readonly className: string;
  readonly label: string;
  readonly percent: number;
  /** A positive count can have a share that rounds down to 0%. */
  readonly tokens?: number;
};

/** The graphic alone owns the meter semantics. Its figure and legend sit beside it. */
export const MeterBar = ({
  figure,
  label,
  percent,
  segments,
  tone = "off",
}: {
  readonly figure: string;
  readonly label: string;
  readonly percent: number;
  readonly segments?: readonly MeterSegment[];
  readonly tone?: StatusTone;
}) => (
  <span
    aria-label={label}
    aria-valuemax={100}
    aria-valuemin={0}
    aria-valuenow={percent}
    aria-valuetext={figure}
    className="block h-1.5 w-full overflow-hidden rounded-[var(--radius-control)] bg-[oklch(var(--shell-divider))]"
    role="meter"
  >
    <span aria-hidden="true" className="flex h-full gap-px">
      {segments === undefined ? (
        <span
          className={cn("bg-current", TONE_TEXT[tone])}
          style={{ width: `${percent}%` }}
        />
      ) : (
        segments
          .filter((part) => (part.tokens ?? part.percent) > 0)
          .map((part) => (
            <span
              className={cn("min-w-[2px]", part.className)}
              key={part.label}
              style={{ width: `${part.percent}%` }}
            />
          ))
      )}
    </span>
  </span>
);

export const HealthMeter = ({
  label,
  meter,
  owner,
}: {
  readonly label: string;
  readonly meter: MeterView;
  readonly owner: string;
}) => (
  <span className="inline-flex items-center gap-x-2">
    <span className="w-16">
      <MeterBar {...meter} label={`${owner}, ${label}`} />
    </span>
    <span className={cn("w-12 text-right tabular-nums", META_TEXT, PRIMARY)}>
      {meter.figure}
    </span>
  </span>
);
