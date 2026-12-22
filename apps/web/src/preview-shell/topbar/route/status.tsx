import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@vllnt/ui";

import type { UsageMeter } from "../..";
import { asciiBar, AsciiSpinner } from "../../ascii";
import { ShellLink as Link } from "../../navigation";
import type { NodeConnection, NodeState } from "../model";
import { FONT, ICON_BUTTON, MONO } from "../model";

import { settingsHref } from "./route";

/*
 * The two status marks at the right of the bar: the Node connection as a dot
 * and the executors' usage as a ring. Each is a link to its Settings page, so
 * each takes a Tab stop and shows its tooltip on focus too.
 */

/** One sentence that names the Node and its state: the tooltip, the accessible name and the mobile menu line. */
export const nodeDescriptionOf = ({ name, state }: NodeConnection): string =>
  ({
    connected: `Connected to ${name}`,
    offline: `${name} is offline`,
    reconnecting: `Reconnecting to ${name}`,
  })[state];

/**
 * The mark's look carries the state beside its colour: a solid green dot when
 * connected, a hollow red ring when offline, and moving text while it
 * reconnects.
 */
const DOT: Readonly<Record<Exclude<NodeState, "reconnecting">, string>> = {
  connected: "bg-[oklch(var(--status-done))]",
  offline: "border-[1.5px] border-[oklch(var(--status-failed))]",
};

const NodeMark = ({ state }: { readonly state: NodeState }) =>
  state === "reconnecting" ? (
    <AsciiSpinner
      className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-needs-you))]"
      label="Reconnecting"
      motion="wait"
    />
  ) : (
    <span
      aria-hidden="true"
      className={cn("block h-2 w-2 rounded-full", DOT[state])}
    />
  );

/** The Node connection as a dot, or moving text while it reconnects; the tooltip names the Node. */
export const NodeStatusDot = ({
  connection,
}: {
  readonly connection: NodeConnection;
}) => {
  const description = nodeDescriptionOf(connection);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            aria-label={`${description}. Open Node settings`}
            className={ICON_BUTTON}
            href={settingsHref("node")}
          >
            <NodeMark state={connection.state} />
          </Link>
        </TooltipTrigger>
        <TooltipContent className={FONT}>{description}</TooltipContent>
      </Tooltip>
      <span className="sr-only" role="status">
        {description}
      </span>
    </>
  );
};

export type UsageTone = "full" | "high" | "normal";

export type Usage = {
  /** The executor with the most used. */
  readonly label: string;
  /** Whole percent, 0 to 100. */
  readonly percent: number;
  readonly tone: UsageTone;
};

/** A percent as a whole number between 0 and 100. */
const wholePercent = (percent: number): number =>
  Math.min(100, Math.max(0, Math.round(percent)));

/** Yellow from 80 %, red at 100 %. */
export const toneOf = (percent: number): UsageTone => {
  if (percent >= 100) return "full";
  return percent >= 80 ? "high" : "normal";
};

/**
 * The one reading the ring shows: the meter with the most used. Meters that
 * report no percent do not count; with none left there is no ring.
 */
export const usageOf = (meters: readonly UsageMeter[]): undefined | Usage => {
  const readings = meters.flatMap(({ label, percent }) =>
    percent === undefined ? [] : [{ label, percent: wholePercent(percent) }],
  );
  const top = [...readings].sort((a, b) => b.percent - a.percent).at(0);
  return top === undefined ? undefined : { ...top, tone: toneOf(top.percent) };
};

const ARC: Readonly<Record<UsageTone, string>> = {
  full: "stroke-[oklch(var(--status-failed))]",
  high: "stroke-[oklch(var(--status-needs-you))]",
  normal: "stroke-[oklch(var(--shell-text-secondary))]",
};

const BAR: Readonly<Record<UsageTone, string>> = {
  full: "text-[oklch(var(--status-failed))]",
  high: "text-[oklch(var(--status-needs-you))]",
  normal: "",
};

/** One executor's line in the tooltip: its name, a text bar and the percent. */
const MeterRow = ({ meter }: { readonly meter: UsageMeter }) => {
  if (meter.percent === undefined) {
    return (
      <li className="flex gap-2">
        <span className="w-24 truncate">{meter.label}</span>
        <span className="text-[oklch(var(--shell-text-muted))]">
          no reading
        </span>
      </li>
    );
  }
  const percent = wholePercent(meter.percent);
  return (
    <li className="flex gap-2">
      <span className="w-24 truncate">{meter.label}</span>
      <span aria-hidden="true" className={BAR[toneOf(percent)]}>
        {asciiBar(percent / 100)}
      </span>
      <span className="w-9 text-right tabular-nums">{percent}%</span>
    </li>
  );
};

/**
 * A compact ring of the busiest executor's allowance in use; it opens the
 * providers page. The tooltip lists every executor as a text bar.
 */
export const UsageRing = ({
  meters,
}: {
  readonly meters: readonly UsageMeter[];
}) => {
  const usage = usageOf(meters);
  if (usage === undefined) return null;
  const description = `${usage.label} at ${usage.percent}%`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          aria-label={`Usage: ${description}. Open providers`}
          className={ICON_BUTTON}
          href={settingsHref("clis")}
        >
          <svg
            aria-hidden="true"
            className="h-4 w-4 -rotate-90"
            fill="none"
            viewBox="0 0 16 16"
          >
            <circle
              className="stroke-[oklch(var(--shell-text-muted)/0.35)]"
              cx="8"
              cy="8"
              r="6"
              strokeWidth="2"
            />
            <circle
              className={ARC[usage.tone]}
              cx="8"
              cy="8"
              pathLength={100}
              r="6"
              strokeDasharray={`${usage.percent} 100`}
              strokeLinecap="round"
              strokeWidth="2"
            />
          </svg>
        </Link>
      </TooltipTrigger>
      <TooltipContent className={cn(FONT, MONO)}>
        <ul className="space-y-1">
          {meters.map((meter) => (
            <MeterRow key={meter.id} meter={meter} />
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
};
