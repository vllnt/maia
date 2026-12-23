import type { TurnTokenUsage } from "@maiaos/sdk";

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

export const DAY = 86_400_000;

export const add = (left: TokenTotals, right: TokenTotals): TokenTotals => ({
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
