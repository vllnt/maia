import type { StatusTone } from "@maiaos/client-core/status-tone";

import type {
  ConnectionRecord,
  ConnectionUsage,
  UsageUnavailableReason,
  UsageWindow,
} from "../..";
import { percentText, relativeText } from "../..";

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

/** A window's length in its largest whole unit: 300 is `5h`, 10080 is `7d`, 90 is `90m`. */
const lengthOf = (minutes: number): string => {
  if (minutes % MINUTES_PER_DAY === 0)
    return `${String(minutes / MINUTES_PER_DAY)}d`;
  if (minutes % MINUTES_PER_HOUR === 0)
    return `${String(minutes / MINUTES_PER_HOUR)}h`;
  return `${String(minutes)}m`;
};

/** The words for a window: its length when the Node gave one, else its kind, or its id for `other`. */
export const windowLabel = ({
  id,
  kind,
  windowMinutes,
}: UsageWindow): string => {
  if (windowMinutes !== undefined) return lengthOf(windowMinutes);
  return kind === "other" ? id : kind;
};

/** Calm below 80%, a warning from 80%, a block at 100%. */
export const usageTone = (percent: number): StatusTone => {
  if (percent >= 100) return "broken";
  return percent >= 80 ? "needs-you" : "off";
};

export type MeterView = {
  readonly figure: string;
  readonly id: string;
  readonly label: string;
  readonly percent: number;
  readonly reset?: string;
  readonly tone: StatusTone;
};

/** One quota window as a meter row: the Node's figure, never recomputed. */
export const meterOf = (window: UsageWindow, now: number): MeterView => {
  const percent = Math.min(100, Math.max(0, window.usedPercent));
  const reset =
    window.resetsAt === undefined
      ? undefined
      : relativeText(window.resetsAt, now);
  return {
    figure: percentText(window.usedPercent),
    id: window.id,
    label: windowLabel(window),
    percent,
    ...(reset === undefined ? {} : { reset: `resets ${reset}` }),
    tone: usageTone(percent),
  };
};

const UNAVAILABLE: Readonly<Record<UsageUnavailableReason, string>> = {
  probeFailed: "The last usage check failed.",
  signedOut: "This account is signed out, so its usage is unknown.",
  unsupported: "This account reports no usage.",
};

/** Why a Connection shows no meters: the Node's own words, or a plain line for its reason. */
export const unavailableText = (
  unavailable: NonNullable<ConnectionUsage["unavailable"]>,
): string => unavailable.message ?? UNAVAILABLE[unavailable.reason];

/** Whether a Connection takes work: disabled, limited until a time, or ready. */
export const connectionStatus = (
  { limitedUntil, state }: Pick<ConnectionRecord, "limitedUntil" | "state">,
  now: number,
): { readonly label: string; readonly tone: StatusTone } => {
  if (state === "disabled") return { label: "Disabled", tone: "off" };
  const until =
    limitedUntil !== undefined && Date.parse(limitedUntil) > now
      ? relativeText(limitedUntil, now)
      : undefined;
  if (until !== undefined)
    return { label: `Limited, resumes ${until}`, tone: "needs-you" };
  return { label: "Ready", tone: "ok" };
};
