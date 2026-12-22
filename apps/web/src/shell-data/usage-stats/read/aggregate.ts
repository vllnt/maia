import { turnTokenUsageSchema } from "@maiaos/protocol";
import type {
  Session,
  SessionEvent,
  SessionHistoryMessage,
  TurnTokenUsage,
} from "@maiaos/sdk";

/** Token counts summed over turns: what a turn's `tokenUsage` reports. */
export type TokenTotals = {
  readonly cachedInput: number;
  readonly input: number;
  /** Model calls the runtime reported; turns that reported none add nothing. */
  readonly modelCalls: number;
  readonly output: number;
  readonly reasoningOutput: number;
  readonly total: number;
};

export const NO_TOKENS: TokenTotals = {
  cachedInput: 0,
  input: 0,
  modelCalls: 0,
  output: 0,
  reasoningOutput: 0,
  total: 0,
};

/** How a turn ended, as its last turn event says; `open` while it has none. */
export type TurnOutcome = "completed" | "failed" | "interrupted" | "open";

/** One turn of a Session, from its turn events (`session.events.list`). */
export type TurnUsage = {
  /** The instant of its last turn event. */
  readonly at: string;
  /** The context in use at the turn's last model call, and the model's window, when the runtime reported both. */
  readonly context?: { readonly tokens: number; readonly window: number };
  readonly outcome: TurnOutcome;
  /** What the turn's completion reported; absent when it reported none or has not completed. */
  readonly tokens?: TokenTotals;
  readonly turnId: string;
};

/** One Session's use, from the events and history the page read. */
export type SessionUsage = {
  /** False when a read stopped at its page bound, so the figures are a floor. */
  readonly complete: boolean;
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly tokens: TokenTotals;
  /** Tool steps by tool name, from the Session's history summary. */
  readonly tools: ReadonlyMap<string, number>;
  /** Turns in the order they first appear. */
  readonly turns: readonly TurnUsage[];
};

/** A day's figures: its UTC date (`2026-11-23`), tokens and turns. */
export type DayUsage = {
  readonly date: string;
  readonly tokens: number;
  readonly turns: number;
};

/** One line of a breakdown: a key (executor, model, tool, Project, Session) and its figures. */
export type BreakdownRow = {
  readonly key: string;
  readonly sessions: number;
  readonly tokens: number;
  readonly toolSteps: number;
  readonly turns: number;
};

/** The use of a set of Sessions over a window. */
export type UsageRollup = {
  readonly byExecutor: readonly BreakdownRow[];
  readonly byModel: readonly BreakdownRow[];
  readonly byProject: readonly BreakdownRow[];
  readonly bySession: readonly BreakdownRow[];
  /** One entry per tool, with its steps; Sessions and turns are not split by tool. */
  readonly byTool: readonly BreakdownRow[];
  /** False when any Session's figures are a floor. */
  readonly complete: boolean;
  /** Every day of the window, oldest first, empty days included. */
  readonly daily: readonly DayUsage[];
  readonly failedTurns: number;
  /** Completed turns that reported token usage. */
  readonly reportedTurns: number;
  readonly sessions: number;
  readonly tokens: TokenTotals;
  readonly toolSteps: number;
  readonly turns: number;
};

/** The words a key takes when the Session does not name one. */
export const UNKNOWN_KEY = "unknown";

const DAY = 86_400_000;

const add = (left: TokenTotals, right: TokenTotals): TokenTotals => ({
  cachedInput: left.cachedInput + right.cachedInput,
  input: left.input + right.input,
  modelCalls: left.modelCalls + right.modelCalls,
  output: left.output + right.output,
  reasoningOutput: left.reasoningOutput + right.reasoningOutput,
  total: left.total + right.total,
});

/** A turn's `tokenUsage` as totals. */
export const tokensOfUsage = (usage: TurnTokenUsage): TokenTotals => ({
  cachedInput: usage.cachedInputTokens,
  input: usage.inputTokens,
  modelCalls: usage.modelCallCount ?? 0,
  output: usage.outputTokens,
  reasoningOutput: usage.reasoningOutputTokens,
  total: usage.totalTokens,
});

/** How a turn event leaves its turn; none for an event that is not a turn's. */
const outcomeOf = (eventType: string): TurnOutcome | undefined => {
  switch (eventType) {
    case "turn.completed":
      return "completed";
    case "turn.failed":
      return "failed";
    case "turn.interrupted":
      return "interrupted";
    case "turn.dispatching":
    case "turn.queued":
    case "turn.started":
      return "open";
    default:
      return undefined;
  }
};

/** Whether an event means the turn ran: anything past queued and dispatching. */
const ranAt = (eventType: string): boolean =>
  eventType !== "turn.queued" && eventType !== "turn.dispatching";

/**
 * The token report of a `turn.completed` payload. The Node sends it, but the
 * event type names the payload's `turnId` alone, so the page checks the
 * field against the protocol's own schema; a malformed one counts as none.
 */
const usageOfPayload = (payload: object): TurnTokenUsage | undefined => {
  if (!("tokenUsage" in payload)) return undefined;
  const parsed = turnTokenUsageSchema.safeParse(payload.tokenUsage);
  return parsed.success ? parsed.data : undefined;
};

/** What a token report adds to a turn: its totals, and its context when it gave one. */
const reportOf = (
  usage: TurnTokenUsage | undefined,
): Pick<TurnUsage, "context" | "tokens"> => {
  if (usage === undefined) return {};
  const { contextTokens, contextWindow } = usage;
  return {
    tokens: tokensOfUsage(usage),
    ...(contextTokens === undefined || contextWindow === undefined
      ? {}
      : { context: { tokens: contextTokens, window: contextWindow } }),
  };
};

type HeldTurn = TurnUsage & { readonly ran: boolean };

/** The turns so far with one more event folded in; an event that is no turn's leaves them. */
const withEvent = (
  turns: ReadonlyMap<string, HeldTurn>,
  { eventType, payload, recordedAt }: SessionEvent,
): ReadonlyMap<string, HeldTurn> => {
  const outcome = outcomeOf(eventType);
  if (outcome === undefined || !("turnId" in payload)) return turns;
  const { turnId } = payload;
  const report =
    eventType === "turn.completed" ? reportOf(usageOfPayload(payload)) : {};
  return new Map([
    ...turns,
    [
      turnId,
      {
        at: recordedAt,
        outcome,
        ran: (turns.get(turnId)?.ran ?? false) || ranAt(eventType),
        turnId,
        ...report,
      },
    ],
  ]);
};

/**
 * The turns of a Session from its events, in the order each first appears,
 * each with its last outcome. The list drops a turn the Node queued but
 * never ran, unless a later event settled it.
 */
export const turnsOf = (
  events: readonly SessionEvent[],
): readonly TurnUsage[] =>
  [...events.reduce(withEvent, new Map<string, HeldTurn>()).values()]
    .filter(({ outcome, ran }) => ran || outcome !== "open")
    .map(({ ran: _ran, ...turn }) => turn);

/**
 * Tool steps by tool name, from `session.history.read`: one per `tool`
 * message. The history summarizes, so tool calls made together in one step
 * count once, under the first one's name.
 */
export const toolsOf = (
  messages: readonly SessionHistoryMessage[],
): ReadonlyMap<string, number> =>
  messages
    .filter(({ role }) => role === "tool")
    .reduce((tools, { toolName }) => {
      const name = toolName ?? UNKNOWN_KEY;
      return new Map([...tools, [name, (tools.get(name) ?? 0) + 1]]);
    }, new Map<string, number>());

const sumTokens = (turns: readonly TurnUsage[]): TokenTotals =>
  turns.reduce(
    (total, { tokens }) => (tokens === undefined ? total : add(total, tokens)),
    NO_TOKENS,
  );

/** The executor fields of a Session's use: its kind, account and model, when it names one. */
const executorFieldsOf = (
  executor: Session["executor"],
): Pick<SessionUsage, "connectionId" | "executor" | "model"> =>
  executor === undefined
    ? {}
    : {
        connectionId: executor.connectionId,
        executor: executor.kind,
        ...(executor.model === undefined ? {} : { model: executor.model }),
      };

/** One Session's use from the reads of its events and history. */
export const sessionUsageOf = ({
  complete,
  events,
  messages,
  session: { executor, id, projectId },
}: {
  readonly complete: boolean;
  readonly events: readonly SessionEvent[];
  readonly messages: readonly SessionHistoryMessage[];
  readonly session: Pick<Session, "executor" | "id" | "projectId">;
}): SessionUsage => {
  const turns = turnsOf(events);
  return {
    complete,
    projectId,
    sessionId: id,
    tokens: sumTokens(turns),
    tools: toolsOf(messages),
    turns,
    ...executorFieldsOf(executor),
  };
};

/** The UTC date of an instant: `2026-11-23`. */
const dateOf = (instant: number): string =>
  new Date(instant).toISOString().slice(0, 10);

const dayOfTurn = ({ at }: TurnUsage): string => dateOf(Date.parse(at));

/** The days a window covers, ending on the day of `now`, oldest first. */
export const windowDays = (now: number, days: number): readonly string[] =>
  Array.from({ length: Math.max(0, days) }, (_, index) =>
    dateOf(now - (days - 1 - index) * DAY),
  );

/** A window of days ending on the day of `now`. */
export type UsageWindow = { readonly days: number; readonly now: number };

/** The turns on the days of a window, in their order; every turn without one. */
export const turnsInWindow = (
  turns: readonly TurnUsage[],
  window?: UsageWindow,
): readonly TurnUsage[] => {
  if (window === undefined) return turns;
  const days = new Set(windowDays(window.now, window.days));
  return turns.filter((turn) => days.has(dayOfTurn(turn)));
};

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** One figure a breakdown counts: under a key, for a Session. */
type Entry = Omit<BreakdownRow, "key" | "sessions"> & {
  readonly key: string;
  readonly sessionId: string;
};

type Tally = Omit<BreakdownRow, "key" | "sessions"> & {
  readonly sessions: ReadonlySet<string>;
};

const tallyWith = (tally: Tally | undefined, entry: Entry): Tally => ({
  sessions: new Set([...(tally?.sessions ?? []), entry.sessionId]),
  tokens: (tally?.tokens ?? 0) + entry.tokens,
  toolSteps: (tally?.toolSteps ?? 0) + entry.toolSteps,
  turns: (tally?.turns ?? 0) + entry.turns,
});

/** Entries grouped by key as rows, biggest first by tokens, then turns, then steps, then key. */
const rowsOf = (entries: readonly Entry[]): readonly BreakdownRow[] =>
  [
    ...entries
      .reduce(
        (tallies, entry) =>
          new Map([
            ...tallies,
            [entry.key, tallyWith(tallies.get(entry.key), entry)],
          ]),
        new Map<string, Tally>(),
      )
      .entries(),
  ]
    .map(([key, tally]) => ({
      key,
      sessions: tally.sessions.size,
      tokens: tally.tokens,
      toolSteps: tally.toolSteps,
      turns: tally.turns,
    }))
    .toSorted(
      (left, right) =>
        right.tokens - left.tokens ||
        right.turns - left.turns ||
        right.toolSteps - left.toolSteps ||
        left.key.localeCompare(right.key, "en"),
    );

/** A Session counted in a window: its use and its turns on the window's days. */
type Counted = {
  readonly turns: readonly TurnUsage[];
  readonly usage: SessionUsage;
};

const stepsOf = ({ tools }: SessionUsage): number => sum([...tools.values()]);

/** The rows of each breakdown of the counted Sessions. */
const breakdownsOf = (counted: readonly Counted[]) => {
  const entries = (keyOf: (usage: SessionUsage) => string) =>
    rowsOf(
      counted.map(({ turns, usage }) => ({
        key: keyOf(usage),
        sessionId: usage.sessionId,
        tokens: sumTokens(turns).total,
        toolSteps: stepsOf(usage),
        turns: turns.length,
      })),
    );
  return {
    byExecutor: entries(({ executor }) => executor ?? UNKNOWN_KEY),
    byModel: entries(({ model }) => model ?? UNKNOWN_KEY),
    byProject: entries(({ projectId }) => projectId),
    bySession: entries(({ sessionId }) => sessionId),
    byTool: rowsOf(
      counted.flatMap(({ usage }) =>
        [...usage.tools].map(([key, toolSteps]) => ({
          key,
          sessionId: usage.sessionId,
          tokens: 0,
          toolSteps,
          turns: 0,
        })),
      ),
    ),
  };
};

/** Tokens and turns per day: each day of the window, or the days that had a turn. */
const dailyOf = (
  turns: readonly TurnUsage[],
  window: undefined | UsageWindow,
): readonly DayUsage[] => {
  const empty = (
    window === undefined ? [] : windowDays(window.now, window.days)
  ).map((date): DayUsage => ({ date, tokens: 0, turns: 0 }));
  const days = turns.reduce(
    (held, turn) => {
      const date = dayOfTurn(turn);
      const day = held.get(date);
      return new Map([
        ...held,
        [
          date,
          {
            date,
            tokens: (day?.tokens ?? 0) + (turn.tokens?.total ?? 0),
            turns: (day?.turns ?? 0) + 1,
          },
        ],
      ]);
    },
    new Map(empty.map((day) => [day.date, day])),
  );
  return [...days.values()].toSorted((left, right) =>
    left.date.localeCompare(right.date, "en"),
  );
};

/**
 * The use of a set of Sessions. With `window`, the turns on its days count
 * and `daily` holds each of them; without, every turn counts and `daily`
 * holds the days that had any. Tool steps carry no time in the history, so
 * they count whatever the window, for each Session that ran in it.
 */
export const rollUp = (
  sessions: readonly SessionUsage[],
  window?: UsageWindow,
): UsageRollup => {
  const counted = sessions
    .map((usage): Counted => ({
      turns: turnsInWindow(usage.turns, window),
      usage,
    }))
    .filter(({ turns }) => window === undefined || turns.length > 0);
  const turns = counted.flatMap((entry) => entry.turns);
  return {
    ...breakdownsOf(counted),
    complete: counted.every(({ usage }) => usage.complete),
    daily: dailyOf(turns, window),
    failedTurns: turns.filter(({ outcome }) => outcome === "failed").length,
    reportedTurns: turns.filter(({ tokens }) => tokens !== undefined).length,
    sessions: counted.length,
    tokens: sumTokens(turns),
    toolSteps: sum(counted.map(({ usage }) => stepsOf(usage))),
    turns: turns.length,
  };
};
