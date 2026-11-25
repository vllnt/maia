import type { ConnectionUsage } from "@maiaos/sdk";

import { spanText } from "../session-state";

import type { UsageReading } from "./usage";

type UsageWindow = ConnectionUsage["windows"][number];

type Unavailable = NonNullable<ConnectionUsage["unavailable"]>;

/** When a window resets, as the row shows it and as a screen reader hears it. */
export type ResetDisplay = {
  /** The instant the Node gave, for the `<time>` element. */
  readonly at: string;
  readonly spoken: string;
  /** `in 3h`, `2h ago` or `now`. */
  readonly text: string;
};

/** One quota window of an account. Every field is the Node's, or a plain rewording of it. */
export type MeterRow = {
  /** What the bar fills to: the Node's `usedPercent`. */
  readonly figure: string;
  readonly id: string;
  /** The window's length when the Node gave one (`5h`, `7d`), else its kind. */
  readonly label: string;
  readonly percent: number;
  readonly reset?: ResetDisplay;
  /** What a screen reader hears as the meter's value. */
  readonly spoken: string;
  /** What names the meter: the account and the window. */
  readonly title: string;
};

/**
 * What the sidebar shows of one account: its windows as meters, or the
 * Node's word for why it has none.
 */
export type UsageDisplay =
  | {
      readonly connectionId: string;
      readonly kind: "meters";
      readonly name: string;
      readonly rows: readonly MeterRow[];
    }
  | {
      readonly connectionId: string;
      readonly kind: "note";
      readonly name: string;
      readonly text: string;
    };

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
const labelOf = ({ id, kind, windowMinutes }: UsageWindow): string => {
  if (windowMinutes !== undefined) return lengthOf(windowMinutes);
  return kind === "other" ? id : kind;
};

/** The Node's figure to a tenth, which is how the Node reports it: `42`, `12.3`. */
const figureOf = (percent: number): string =>
  `${String(Math.round(percent * 10) / 10)}%`;

/** When a window resets, from the Node's instant. An instant the page cannot read shows nothing. */
const resetOf = (at: string, now: number): ResetDisplay | undefined => {
  const then = Date.parse(at);
  if (Number.isNaN(then)) return undefined;
  const span = spanText(Math.abs(then - now));
  if (span === "now") return { at, spoken: "resets now", text: "now" };
  return then > now
    ? { at, spoken: `resets in ${span}`, text: `in ${span}` }
    : { at, spoken: `reset ${span} ago`, text: `${span} ago` };
};

const rowOf = (window: UsageWindow, name: string, now: number): MeterRow => {
  const label = labelOf(window);
  const figure = figureOf(window.usedPercent);
  const reset =
    window.resetsAt === undefined ? undefined : resetOf(window.resetsAt, now);
  return {
    figure,
    id: window.id,
    label,
    percent: window.usedPercent,
    ...(reset === undefined ? {} : { reset }),
    spoken: `${figure} used${reset === undefined ? "" : `, ${reset.spoken}`}`,
    title: `${name} ${label}`,
  };
};

/** What the page says when the Node gave a reason and no words of its own. */
const REASONS: Readonly<Record<Unavailable["reason"], string>> = {
  ["probe_failed"]: "Usage could not be read.",
  ["signed_out"]: "This account is signed out.",
  unsupported: "This account does not report usage.",
};

/** One account as the sidebar shows it, or nothing when it has no windows and no reason. */
const accountOf = (
  { connectionId, name, usage }: UsageReading["results"][number]["connection"],
  now: number,
): undefined | UsageDisplay => {
  if (usage === undefined) return undefined;
  if (usage.windows.length > 0)
    return {
      connectionId,
      kind: "meters",
      name,
      rows: usage.windows.map((window) => rowOf(window, name, now)),
    };
  return usage.unavailable === undefined
    ? undefined
    : {
        connectionId,
        kind: "note",
        name,
        text: usage.unavailable.message ?? REASONS[usage.unavailable.reason],
      };
};

/**
 * The accounts of a read as what the sidebar shows, in the Node's order. It
 * covers every variant of a `connection.usage.show` answer: an account with
 * windows gets a meter per window; one the Node says is unavailable gets the
 * Node's own message, or the reason in plain words; one with neither is
 * dropped, so a person is never shown a frame with nothing in it. It never adds a
 * limit, a total or a percentage the Node did not give, and a Node that
 * reports no accounts gives an empty list.
 */
export const displayUsage = ({
  readAt,
  results,
}: UsageReading): readonly UsageDisplay[] =>
  results.flatMap(({ connection }) => accountOf(connection, readAt) ?? []);
