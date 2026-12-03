import type { StatusTone } from "@maiaos/client-core/status-tone";

import { asciiBar } from "../../ascii";
import type { Member } from "../access";

import type {
  Dimension,
  Measure,
  UsageData,
  UsageRange,
  UsageRow,
} from "./model";

import { countText, formatInstant, percentText, relativeText } from "..";

const DAY = 86_400_000;
const NUMBER = new Intl.NumberFormat("en-US");

export const RANGES: readonly {
  readonly id: UsageRange;
  readonly label: string;
}[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "month", label: "This month" },
];

export const DIMENSIONS: readonly {
  readonly id: Dimension;
  readonly label: string;
}[] = [
  { id: "person", label: "Person" },
  { id: "agent", label: "Agent" },
  { id: "project", label: "Project" },
  { id: "model", label: "Model" },
];

export const MEASURES: readonly {
  readonly id: Measure;
  readonly label: string;
}[] = [
  { id: "cost", label: "Cost" },
  { id: "activity", label: "Activity" },
];

const idOf = <TItem extends { readonly id: string }>(
  items: readonly TItem[],
  value: string,
  fallback: TItem["id"],
): TItem["id"] => items.find(({ id }) => id === value)?.id ?? fallback;

/** The range a form value names; anything else reads as 30 days. */
export const rangeOf = (value: string): UsageRange =>
  idOf(RANGES, value, "30d");

export const dimensionOf = (value: string): Dimension =>
  idOf(DIMENSIONS, value, "person");

export const measureOf = (value: string): Measure =>
  idOf(MEASURES, value, "cost");

/** The days a range covers, ending on the sample day: this month runs from the 1st. */
export const daysOf = (range: UsageRange, now: number): number => {
  if (range === "7d") return 7;
  return range === "30d" ? 30 : new Date(now).getUTCDate();
};

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

const tail = (values: readonly number[], days: number): readonly number[] =>
  values.slice(-days);

/** The figure per day that the chart draws. */
export const seriesOf = (
  data: UsageData,
  options: {
    readonly measure: Measure;
    readonly now: number;
    readonly range: UsageRange;
  },
): readonly number[] =>
  tail(
    options.measure === "cost" ? data.daily.credits : data.daily.sessions,
    daysOf(options.range, options.now),
  );

const LEVELS = "▁▂▃▄▅▆▇█";

/** One block per value, as tall as the value is against the largest. */
export const sparkline = (values: readonly number[]): string => {
  const top = Math.max(0, ...values);
  return values
    .map((value) =>
      top === 0
        ? LEVELS.charAt(0)
        : LEVELS.charAt(Math.round((value / top) * (LEVELS.length - 1))),
    )
    .join("");
};

/** The busiest day of a series, as text for the line under the chart. */
export const peakText = (
  values: readonly number[],
  options: { readonly measure: Measure; readonly now: number },
): string => {
  const top = Math.max(0, ...values);
  const index = values.indexOf(top);
  const day = formatInstant(
    new Date(options.now - (values.length - 1 - index) * DAY).toISOString(),
  ).split(",")[0];
  const figure =
    options.measure === "cost"
      ? creditsText(top)
      : countText(top, "Session", "Sessions");
  return `Busiest day ${day ?? ""}: ${figure}`;
};

export const creditsText = (credits: number): string =>
  `${NUMBER.format(credits)} ${credits === 1 ? "credit" : "credits"}`;

/** Tokens, given in thousands: `700K`, `9.1M`. */
export const tokensText = (thousands: number): string =>
  thousands >= 1000
    ? `${String(Math.round(thousands / 100) / 10)}M`
    : `${String(thousands)}K`;

type Figures = {
  readonly credits: number;
  readonly sessions: number;
  readonly tokens: number;
};

/** The figure a line leads with: credits for Cost, Sessions for Activity. */
export const headlineOf = (
  figures: Pick<Figures, "credits" | "sessions">,
  measure: Measure,
): string =>
  measure === "cost"
    ? creditsText(figures.credits)
    : countText(figures.sessions, "Session", "Sessions");

/** The other figures of a line: what the headline leaves out, and the tokens. */
export const detailOf = (figures: Figures, measure: Measure): string =>
  [
    measure === "cost"
      ? countText(figures.sessions, "Session", "Sessions")
      : creditsText(figures.credits),
    `${tokensText(figures.tokens)} tokens`,
  ].join(" · ");

export type RowView = {
  readonly bar: string;
  readonly credits: number;
  readonly id: string;
  readonly lastActive: string;
  readonly name: string;
  readonly percent: string;
  readonly principal?: UsageRow["principal"];
  readonly sessions: number;
  readonly share: number;
  readonly tokens: number;
};

const ratioOf = (slice: readonly number[], all: readonly number[]): number =>
  sum(all) === 0 ? 0 : sum(slice) / sum(all);

type RowOptions = {
  readonly dimension: Dimension;
  readonly measure: Measure;
  readonly now: number;
  readonly range: UsageRange;
};

const figureOf = (
  row: Pick<UsageRow, "credits" | "sessions">,
  measure: Measure,
): number => (measure === "cost" ? row.credits : row.sessions);

/** The rows hold 30 days; a shorter range takes the share of the days it covers. */
const scaledRows = (
  data: UsageData,
  options: RowOptions,
): readonly UsageRow[] => {
  const days = daysOf(options.range, options.now);
  const creditScale = ratioOf(
    tail(data.daily.credits, days),
    data.daily.credits,
  );
  const sessionScale = ratioOf(
    tail(data.daily.sessions, days),
    data.daily.sessions,
  );
  return data.rows[options.dimension].map((row) => ({
    ...row,
    credits: Math.round(row.credits * creditScale),
    sessions: Math.round(row.sessions * sessionScale),
    tokens: Math.round(row.tokens * creditScale),
  }));
};

const viewOf = (row: UsageRow, share: number, now: number): RowView => ({
  bar: asciiBar(share),
  credits: row.credits,
  id: row.id,
  lastActive: relativeText(row.lastActiveAt, now) ?? "Unknown time",
  name: row.name,
  percent: percentText(share * 100),
  sessions: row.sessions,
  share,
  tokens: row.tokens,
  ...(row.principal === undefined ? {} : { principal: row.principal }),
});

/** The rows of one breakdown for a range, biggest first by the measure. */
export const rowsOf = (
  data: UsageData,
  options: RowOptions,
): readonly RowView[] => {
  const { measure, now } = options;
  const scaled = scaledRows(data, options);
  const total = sum(scaled.map((row) => figureOf(row, measure)));
  return scaled
    .toSorted(
      (left, right) =>
        figureOf(right, measure) - figureOf(left, measure) ||
        left.name.localeCompare(right.name, "en"),
    )
    .map((row) =>
      viewOf(row, total === 0 ? 0 : figureOf(row, measure) / total, now),
    );
};

export const totalsOf = (rows: readonly RowView[]): Figures => ({
  credits: sum(rows.map((row) => row.credits)),
  sessions: sum(rows.map((row) => row.sessions)),
  tokens: sum(rows.map((row) => row.tokens)),
});

export type LimitView = {
  readonly bar: string;
  readonly figure: string;
  readonly note: string;
  readonly tone: StatusTone;
};

const toneOf = (ratio: number, warnAt: number): StatusTone => {
  if (ratio >= 1) return "broken";
  return ratio >= warnAt ? "needs-you" : "off";
};

/** The limit meter for the month so far: bar, figure, and the tone it takes at the warning and at the limit. */
export const limitOf = (data: UsageData, now: number): LimitView => {
  const { credits, resetsAt, warnAt } = data.limit;
  const used = sum(tail(data.daily.credits, daysOf("month", now)));
  const ratio = credits === 0 ? 0 : used / credits;
  const tone = toneOf(ratio, warnAt);
  return {
    bar: asciiBar(ratio, 20),
    figure: `${NUMBER.format(used)} of ${creditsText(credits)} (${percentText(ratio * 100)})`,
    note: `Owners are told at ${percentText(warnAt * 100)}. The month resets ${formatInstant(resetsAt)}.`,
    tone,
  };
};

/** Who holds a seat: active people and Agents. A suspended or invited person holds none. */
export const seatsText = (members: readonly Member[]): string => {
  const held = (kind: "agent" | "person"): number =>
    members.filter(
      ({ principal, state }) => principal.kind === kind && state === "active",
    ).length;
  return `${countText(held("person"), "person", "people")} and ${countText(held("agent"), "Agent", "Agents")} hold a seat.`;
};

const figuresOf = (name: string, figures: Figures): readonly string[] => [
  name,
  String(figures.sessions),
  String(figures.tokens),
  String(figures.credits),
];

/** The breakdown as CSV rows: a header, one row per line, and a total. */
export const usageRows = (
  rows: readonly RowView[],
  dimension: Dimension,
): readonly (readonly string[])[] => [
  [
    DIMENSIONS.find(({ id }) => id === dimension)?.label ?? "",
    "Sessions",
    "Tokens (thousands)",
    "Credits",
    "Share",
    "Last active",
  ],
  ...rows.map((row) => [
    ...figuresOf(row.name, row),
    row.percent,
    row.lastActive,
  ]),
  [...figuresOf("Total", totalsOf(rows)), "", ""],
];
