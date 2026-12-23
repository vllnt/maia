import { executorNameOf } from "../../../preview-shell/executor-icon";
import { formatInstant } from "../../../preview-shell/settings";
import {
  type Breakdown,
  figureText,
  fullText,
  type StatsGap,
  type StatsView,
  type StatsWindow,
  tokensText,
} from "../../../preview-shell/stats";

import { rollUp, turnsInWindow } from "./aggregate";
import {
  type BreakdownRow,
  type SessionUsage,
  type TurnUsage,
  UNKNOWN_KEY,
  type UsageRollup,
} from "./totals";

/** The windows a usage panel offers: two spans of days, and every turn the page read. */
export const WINDOWS: readonly StatsWindow[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "all", label: "All" },
];

const WINDOW_SPANS: readonly { readonly days: number; readonly id: string }[] =
  [
    { days: 7, id: "7d" },
    { days: 30, id: "30d" },
  ];

/** The days a window id covers; none for `all` or an id the panel does not offer. */
export const daysOfWindow = (id: string): number | undefined =>
  WINDOW_SPANS.find((span) => span.id === id)?.days;

/** The page's word for the window it shows. */
const windowText = (days: number | undefined): string =>
  days === undefined ? "every turn read" : `the last ${String(days)} days`;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** A UTC date (`2026-11-23`) as `23 Nov`. */
const dayLabel = (date: string): string => {
  const [, month, day] = date.split("-");
  return `${String(Number(day))} ${MONTHS[Number(month) - 1] ?? ""}`;
};

/** Names for the keys of the breakdowns the page cannot name itself. */
export type Names = {
  readonly project?: (projectId: string) => string;
  readonly session?: (sessionId: string) => string;
};

const shareOf = (part: number, whole: number): number =>
  whole === 0 ? 0 : part / whole;

const TOKEN_COLUMNS = ["Sessions", "Turns", "Tokens"];

const tokenBreakdown = (
  rows: readonly BreakdownRow[],
  options: {
    readonly id: string;
    readonly keyLabel: string;
    readonly name: (key: string) => string;
    readonly title: string;
    readonly total: number;
  },
): Breakdown => ({
  columns: TOKEN_COLUMNS,
  empty: "No turn ran in this window.",
  id: options.id,
  keyLabel: options.keyLabel,
  lines: rows.map((row) => ({
    cells: [fullText(row.sessions), fullText(row.turns), fullText(row.tokens)],
    key: row.key,
    name: options.name(row.key),
    share: shareOf(row.tokens, options.total),
  })),
  title: options.title,
});

const toolBreakdown = (
  rows: readonly BreakdownRow[],
  steps: number,
): Breakdown => ({
  columns: ["Steps"],
  empty: "The Session histories show no tool step.",
  id: "tools",
  keyLabel: "Tool",
  lines: rows.map((row) => ({
    cells: [fullText(row.toolSteps)],
    key: row.key,
    name: row.key,
    share: shareOf(row.toolSteps, steps),
  })),
  title: "Tool steps",
});

const OUTCOME_TEXT: Readonly<Record<TurnUsage["outcome"], string>> = {
  completed: "Done",
  failed: "Failed",
  interrupted: "Stopped",
  open: "Running",
};

const contextText = (context: TurnUsage["context"]): string =>
  context === undefined
    ? "—"
    : `${String(Math.round((context.tokens / context.window) * 100))}%`;

/** A Session's turns, newest first, with their token reports. */
const turnBreakdown = (turns: readonly TurnUsage[]): Breakdown => {
  const total = turns.reduce((sum, turn) => sum + (turn.tokens?.total ?? 0), 0);
  return {
    columns: ["State", "Input", "Output", "Total", "Context"],
    empty: "No turn ran in this window.",
    id: "turns",
    keyLabel: "Turn",
    lines: turns.toReversed().map((turn) => ({
      cells: [
        OUTCOME_TEXT[turn.outcome],
        turn.tokens === undefined ? "—" : fullText(turn.tokens.input),
        turn.tokens === undefined ? "—" : fullText(turn.tokens.output),
        turn.tokens === undefined ? "—" : fullText(turn.tokens.total),
        contextText(turn.context),
      ],
      key: turn.turnId,
      name: formatInstant(turn.at),
      share: shareOf(turn.tokens?.total ?? 0, total),
    })),
    title: "Turns",
  };
};

const reportedText = ({ reportedTurns, turns }: UsageRollup): string =>
  reportedTurns === turns
    ? `${fullText(turns)} ${turns === 1 ? "turn" : "turns"} reported`
    : `${fullText(reportedTurns)} of ${fullText(turns)} turns reported`;

const tilesOf = (rollup: UsageRollup, last: StatsView["tiles"][number]) => [
  {
    detail: reportedText(rollup),
    label: "Tokens",
    value: figureText(rollup.tokens.total),
  },
  {
    detail: `${figureText(rollup.tokens.cachedInput)} cached`,
    label: "Input",
    value: figureText(rollup.tokens.input),
  },
  {
    detail: `${figureText(rollup.tokens.reasoningOutput)} reasoning`,
    label: "Output",
    value: figureText(rollup.tokens.output),
  },
  {
    detail:
      rollup.failedTurns === 0
        ? "none failed"
        : `${fullText(rollup.failedTurns)} failed`,
    label: "Turns",
    value: figureText(rollup.turns),
  },
  last,
];

const daysOf = (
  rollup: UsageRollup,
  days: number | undefined,
): StatsView["days"] =>
  days === undefined
    ? undefined
    : {
        bars: rollup.daily.map((day) => ({
          date: day.date,
          label: dayLabel(day.date),
          readout: `${tokensText(day.tokens)} · ${fullText(day.turns)} ${day.turns === 1 ? "turn" : "turns"}`,
          value: day.tokens,
        })),
        caption: `Tokens the completed turns reported, per UTC day, ${windowText(days)}.`,
        title: "Tokens per day",
      };

const FLOOR =
  "At least these figures: a read stopped at its bound (512 events or 500 history messages per Session), or the Node pruned old events.";

const sourceOf = (readAt: number): string =>
  `From the Node's turn events and Session history, read ${formatInstant(new Date(readAt).toISOString())}. Tokens, no cost: the Node records no price.`;

const floorOf = (rollup: UsageRollup) =>
  rollup.complete ? {} : { floor: FLOOR };

/** One Session's usage panel: its figures, a chart per day, its turns and its tool steps. */
export const sessionStatsOf = (
  usage: SessionUsage,
  options: {
    readonly now: number;
    readonly readAt: number;
    readonly window: string;
  },
): StatsView => {
  const days = daysOfWindow(options.window);
  const window = days === undefined ? undefined : { days, now: options.now };
  const rollup = rollUp([usage], window);
  // Tool steps carry no time, so they cover the whole history whatever the window.
  const { byTool, toolSteps } = rollUp([usage]);
  const chart = daysOf(rollup, days);
  return {
    breakdowns: [
      turnBreakdown(turnsInWindow(usage.turns, window)),
      toolBreakdown(byTool, toolSteps),
    ],
    ...(chart === undefined ? {} : { days: chart }),
    ...floorOf(rollup),
    source: sourceOf(options.readAt),
    tiles: tilesOf(rollup, {
      detail: "whole history summary",
      label: "Tool steps",
      value: figureText(toolSteps),
    }),
  };
};

const executorName = (key: string): string =>
  key === UNKNOWN_KEY ? "No executor" : executorNameOf(key);

const modelName = (key: string): string =>
  key === UNKNOWN_KEY ? "Executor default" : key;

/** A key as its own name, for a breakdown the caller gives no names for. */
const asIs = (key: string): string => key;

/** The token tables of a set: what each groups by, and how it names its keys. */
const SET_TABLES = [
  {
    id: "sessions",
    keyLabel: "Session",
    rows: "bySession",
    title: "By Session",
  },
  {
    id: "executors",
    keyLabel: "Executor",
    rows: "byExecutor",
    title: "By executor (as each Session names it now)",
  },
  {
    id: "models",
    keyLabel: "Model",
    rows: "byModel",
    title: "By model (as each Session names it now)",
  },
  {
    id: "projects",
    keyLabel: "Project",
    rows: "byProject",
    title: "By Project",
  },
] as const;

const namerOf = (
  id: (typeof SET_TABLES)[number]["id"],
  names: Names | undefined,
) => {
  if (id === "executors") return executorName;
  if (id === "models") return modelName;
  return (id === "sessions" ? names?.session : names?.project) ?? asIs;
};

/** The breakdowns of a set: by Session, executor, model, Project (two or more) and tool. */
const setBreakdowns = (
  rollup: UsageRollup,
  names: Names | undefined,
): readonly Breakdown[] => [
  ...SET_TABLES.filter(
    ({ id, rows }) => id !== "projects" || rollup[rows].length > 1,
  ).map(({ id, keyLabel, rows, title }) =>
    tokenBreakdown(rollup[rows], {
      id,
      keyLabel,
      name: namerOf(id, names),
      title,
      total: rollup.tokens.total,
    }),
  ),
  toolBreakdown(rollup.byTool, rollup.toolSteps),
];

/**
 * The usage panel of a set of Sessions (a Project, an Agent's, a
 * Workspace's): figures, a chart per day, and the set's breakdowns.
 */
export const setStatsOf = (
  sessions: readonly SessionUsage[],
  options: {
    readonly names?: Names;
    readonly now: number;
    readonly readAt: number;
    readonly window: string;
  },
): StatsView => {
  const days = daysOfWindow(options.window);
  const rollup = rollUp(
    sessions,
    days === undefined ? undefined : { days, now: options.now },
  );
  const chart = daysOf(rollup, days);
  return {
    breakdowns: setBreakdowns(rollup, options.names),
    ...(chart === undefined ? {} : { days: chart }),
    ...floorOf(rollup),
    source: sourceOf(options.readAt),
    tiles: tilesOf(rollup, {
      detail: `in ${windowText(days)}`,
      label: "Sessions",
      value: figureText(rollup.sessions),
    }),
  };
};

/** The empty state of a level with more Sessions than the page reads one by one. */
export const tooManyGap = (
  level: string,
  sessions: number,
  bound: number,
): StatsGap => ({
  body: `This ${level} has ${sessions > bound ? `more than ${String(bound)}` : String(sessions)} Sessions. The Node gives no usage total, so the page would read every Session's events one by one.`,
  title: `No usage total for this ${level} yet`,
});

/** The empty state of a level whose Session list runs past the one page the shell reads. */
export const unlistedGap = (level: string, bound: number): StatsGap => ({
  body: `The page reads the first ${bound.toLocaleString("en")} Sessions of a list, and this ${level}'s list runs past them. The Node gives no usage total, so the page cannot count every Session.`,
  title: `No usage total for this ${level} yet`,
});
