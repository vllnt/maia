import { cn } from "@vllnt/ui";

import type { MeterView } from "./view";

import { TONE_TEXT } from "..";
import { META_TEXT, PRIMARY } from "..";
/** A text bar in the tone's colour with its figure beside it, for a screen reader a meter with a name. */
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
    <span
      aria-label={`${owner}, ${label}`}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={meter.percent}
      aria-valuetext={meter.figure}
      className={cn("font-mono", META_TEXT, TONE_TEXT[meter.tone])}
      role="meter"
    >
      {meter.bar}
    </span>
    <span className={cn("w-12 text-right tabular-nums", META_TEXT, PRIMARY)}>
      {meter.figure}
    </span>
  </span>
);
