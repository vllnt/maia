import type {
  SessionItem,
  SessionItemExtension,
  SessionItemStatus,
  TurnTokenUsage,
} from "@maiaos/protocol";
import { Schema } from "effect";

import type { SessionItemSink } from "../../session/stream/index.js";

import type { CodexRpcRecord } from "./session-channel.js";
import { codexErrorNotification } from "./session-protocol.js";

const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

const runStatus = Schema.Literals([
  "completed",
  "declined",
  "failed",
  "inProgress",
]);
type RunStatus = typeof runStatus.Type;

const agentMessageSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  type: Schema.Literal("agentMessage"),
});
const userMessageSchema = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      text: Schema.optional(Schema.String),
      type: Schema.String,
    }),
  ),
  id: Schema.String,
  type: Schema.Literal("userMessage"),
});
/** `content` holds raw reasoning; Maia reads the visible summary and no more. */
const reasoningSchema = Schema.Struct({
  id: Schema.String,
  summary: Schema.Array(Schema.String),
  type: Schema.Literal("reasoning"),
});
const commandSchema = Schema.Struct({
  aggregatedOutput: Schema.optional(Schema.NullOr(Schema.String)),
  command: Schema.String,
  exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
  id: Schema.String,
  status: runStatus,
  type: Schema.Literal("commandExecution"),
});
const fileChangeSchema = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      diff: Schema.optional(Schema.String),
      kind: Schema.Struct({
        type: Schema.Literals(["add", "delete", "update"]),
      }),
      path: Schema.String,
    }),
  ),
  id: Schema.String,
  status: runStatus,
  type: Schema.Literal("fileChange"),
});
const mcpToolCallSchema = Schema.Struct({
  arguments: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.NullOr(Schema.Struct({ message: Schema.String })),
  ),
  id: Schema.String,
  result: Schema.optional(
    Schema.NullOr(Schema.Struct({ content: Schema.Array(Schema.Unknown) })),
  ),
  server: Schema.String,
  status: runStatus,
  tool: Schema.String,
  type: Schema.Literal("mcpToolCall"),
});
const dynamicToolCallSchema = Schema.Struct({
  arguments: Schema.optional(Schema.Unknown),
  contentItems: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  id: Schema.String,
  status: runStatus,
  tool: Schema.String,
  type: Schema.Literal("dynamicToolCall"),
});

const threadItemSchema = Schema.Union([
  agentMessageSchema,
  userMessageSchema,
  reasoningSchema,
  commandSchema,
  fileChangeSchema,
  mcpToolCallSchema,
  dynamicToolCallSchema,
]);
type ThreadItem = typeof threadItemSchema.Type;
const decodeThreadItem = decodeWith(threadItemSchema);

const itemParametersSchema = Schema.Struct({ item: Schema.Unknown });
const deltaSchema = Schema.Struct({
  delta: Schema.String,
  itemId: Schema.String,
});
const summaryPartSchema = Schema.Struct({
  itemId: Schema.String,
  summaryIndex: Schema.Number,
});
const errorSchema = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
  willRetry: Schema.optional(Schema.Boolean),
});

const decodeItemParameters = decodeWith(itemParametersSchema);
const decodeDelta = decodeWith(deltaSchema);
const decodeSummaryPart = decodeWith(summaryPartSchema);
const decodeError = decodeWith(errorSchema);

const contentText = (content: readonly unknown[]): string =>
  content
    .flatMap((part) => {
      const text = decodeWith(Schema.Struct({ text: Schema.String }))(part);
      return text === undefined ? [] : [text.text];
    })
    .join("\n");

const jsonText = (value: unknown): string | undefined =>
  value === undefined ? undefined : JSON.stringify(value);

/** A present, non-empty text, or nothing. */
const text = (value: null | string | undefined): string | undefined =>
  value === undefined || value === null || value.length === 0
    ? undefined
    : value;

const withOutput = (output: string | undefined) =>
  output === undefined ? {} : { output };
const withArguments = (value: string | undefined) =>
  value === undefined ? {} : { arguments: value };

const mcpOutput = (item: typeof mcpToolCallSchema.Type): string | undefined => {
  if (item.error !== undefined && item.error !== null)
    return item.error.message;
  if (item.result === undefined || item.result === null) return undefined;
  return contentText(item.result.content);
};

type ToolItem = Extract<
  ThreadItem,
  { readonly type: "dynamicToolCall" | "mcpToolCall" }
>;

const toolCallItem = (item: ToolItem): SessionItem =>
  item.type === "mcpToolCall"
    ? {
        ...withArguments(jsonText(item.arguments)),
        kind: "tool_call",
        name: `${item.server}.${item.tool}`,
        ...withOutput(text(mcpOutput(item))),
      }
    : {
        ...withArguments(jsonText(item.arguments)),
        kind: "tool_call",
        name: item.tool,
        ...withOutput(
          item.contentItems === undefined || item.contentItems === null
            ? undefined
            : text(contentText(item.contentItems)),
        ),
      };

const fileChangeItem = (item: typeof fileChangeSchema.Type): SessionItem => ({
  changes: item.changes.map((change) => {
    const diff = text(change.diff);
    return {
      change: change.kind.type,
      ...(diff === undefined ? {} : { diff }),
      path: change.path,
    };
  }),
  kind: "file_change",
});

/** Maps one Codex thread item onto the vocabulary; Maia keeps no raw reasoning. */
export const codexSessionItem = (item: ThreadItem): SessionItem => {
  switch (item.type) {
    case "agentMessage":
      return { kind: "message", role: "assistant", text: item.text };
    case "userMessage":
      return { kind: "message", role: "user", text: contentText(item.content) };
    case "reasoning":
      return { kind: "reasoning", text: item.summary.join("\n\n") };
    case "commandExecution":
      return {
        command: item.command,
        ...(typeof item.exitCode === "number" &&
        Number.isSafeInteger(item.exitCode)
          ? { exitCode: item.exitCode }
          : {}),
        kind: "command",
        ...withOutput(text(item.aggregatedOutput)),
      };
    case "fileChange":
      return fileChangeItem(item);
    case "dynamicToolCall":
    case "mcpToolCall":
      return toolCallItem(item);
  }
};

const completedStatus = (status: RunStatus): SessionItemStatus => {
  if (status === "inProgress") return "incomplete";
  return status;
};

const itemStatus = (item: ThreadItem): SessionItemStatus =>
  "status" in item ? completedStatus(item.status) : "completed";

const extension = (type: string): SessionItemExtension => ({
  data: { itemType: type },
  namespace: "codex",
});

const tokenBreakdownSchema = Schema.Struct({
  cachedInputTokens: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  reasoningOutputTokens: Schema.Number,
  totalTokens: Schema.Number,
});
type TokenBreakdown = typeof tokenBreakdownSchema.Type;

const decodeTokenUsage = decodeWith(
  Schema.Struct({
    tokenUsage: Schema.Struct({
      last: tokenBreakdownSchema,
      modelContextWindow: Schema.optional(Schema.NullOr(Schema.Number)),
      total: tokenBreakdownSchema,
    }),
  }),
);

const subtract = (
  total: TokenBreakdown,
  last: TokenBreakdown,
): TokenBreakdown => ({
  cachedInputTokens: total.cachedInputTokens - last.cachedInputTokens,
  inputTokens: total.inputTokens - last.inputTokens,
  outputTokens: total.outputTokens - last.outputTokens,
  reasoningOutputTokens:
    total.reasoningOutputTokens - last.reasoningOutputTokens,
  totalTokens: total.totalTokens - last.totalTokens,
});

type Context = { contextTokens?: number; contextWindow?: number };

/** The last call's input against the model's window; empty without a window. */
const contextOf = (
  last: TokenBreakdown,
  window: null | number | undefined,
): Context =>
  window === null || window === undefined || window <= 0
    ? {}
    : {
        contextTokens: Math.max(0, Math.round(last.inputTokens)),
        contextWindow: Math.round(window),
      };

const difference = (
  baseline: TokenBreakdown,
  latest: TokenBreakdown,
  key: keyof TokenBreakdown,
): number => Math.max(0, Math.round(latest[key] - baseline[key]));

/**
 * One Codex thread's token usage per turn, from its
 * `thread/tokenUsage/updated` notifications. Each model call raises the
 * thread's total and counts once; Codex repeats an unchanged total when its
 * rate limits change, which counts no call. Maia begins each turn's count when
 * it starts the turn, so a turn that never completed leaves nothing behind.
 */
export class CodexTurnUsage {
  #total: TokenBreakdown | undefined;
  #turn:
    | undefined
    | {
        readonly baseline: TokenBreakdown;
        readonly calls: number;
        /** The last model call's input and the model's window, when reported. */
        readonly context: Context;
        readonly latest: TokenBreakdown;
      };

  /** Starts a new turn's count; the thread's last total stays. */
  begin(): void {
    this.#turn = undefined;
  }

  observe(record: CodexRpcRecord): void {
    if (
      record.kind !== "notification" ||
      record.method !== "thread/tokenUsage/updated"
    )
      return;
    const usage = decodeTokenUsage(record.params)?.tokenUsage;
    if (usage === undefined) return;
    const { last, modelContextWindow, total } = usage;
    const previous = this.#total;
    this.#total = total;
    if (previous !== undefined && total.totalTokens <= previous.totalTokens)
      return;
    this.#turn = {
      baseline: this.#turn?.baseline ?? subtract(total, last),
      calls: (this.#turn?.calls ?? 0) + 1,
      context: contextOf(last, modelContextWindow),
      latest: total,
    };
  }

  /**
   * The turn's usage as the Session records it: `turn()` plus the context in
   * use. The item stream shows the counts alone.
   */
  settlement(): TurnTokenUsage | undefined {
    const usage = this.turn();
    return usage === undefined
      ? undefined
      : { ...usage, ...this.#turn?.context };
  }

  /** The running turn's usage and model calls; nothing when Codex reported none. */
  turn(): TurnTokenUsage | undefined {
    const turn = this.#turn;
    if (turn === undefined) return undefined;
    const { baseline, calls, latest } = turn;
    return {
      cachedInputTokens: difference(baseline, latest, "cachedInputTokens"),
      inputTokens: difference(baseline, latest, "inputTokens"),
      modelCallCount: calls,
      outputTokens: difference(baseline, latest, "outputTokens"),
      reasoningOutputTokens: difference(
        baseline,
        latest,
        "reasoningOutputTokens",
      ),
      totalTokens: difference(baseline, latest, "totalTokens"),
    };
  }
}

/**
 * Reads one Codex app-server turn's notifications and reports its items, with
 * their deltas, to the Session's stream; at `turn/completed` it reports the
 * turn's usage, which its owner counts from the same notifications. Raw
 * reasoning text, account, rate limit, thread and environment notifications
 * never reach the stream.
 */
export class CodexItemStream {
  #errors = 0;

  constructor(
    private readonly sink: SessionItemSink,
    private readonly usage: CodexTurnUsage,
  ) {}

  observe(record: CodexRpcRecord): void {
    if (record.kind !== "notification") return;
    const parameters = record.params;
    switch (record.method) {
      case "item/started":
        this.#itemStarted(parameters);
        return;
      case "item/completed":
        this.#itemCompleted(parameters);
        return;
      case "item/agentMessage/delta":
      case "item/commandExecution/outputDelta":
      case "item/reasoning/summaryTextDelta":
        this.#delta(parameters);
        return;
      case "item/reasoning/summaryPartAdded":
        this.#summaryPart(parameters);
        return;
      case "error":
        this.#error(parameters);
        return;
      case "turn/completed":
        this.#turnCompleted();
    }
  }

  #delta(parameters: unknown): void {
    const delta = decodeDelta(parameters);
    if (delta !== undefined && delta.delta.length > 0)
      this.sink.itemDelta({ key: delta.itemId, text: delta.delta });
  }

  /**
   * The provider's own text can echo a credential fragment, so the durable
   * item carries Maia's words for the error instead.
   */
  #error(parameters: unknown): void {
    const error = decodeError(parameters);
    if (error === undefined) return;
    this.#errors += 1;
    const key = `codex.error.${String(this.#errors)}`;
    const item: SessionItem = {
      kind: "error",
      message:
        error.willRetry === true
          ? "Codex is reconnecting to the model provider."
          : (codexErrorNotification(parameters)?.failure.message ??
            "Codex reported an error."),
      ...(error.willRetry === undefined ? {} : { retrying: error.willRetry }),
    };
    this.sink.itemStarted({ item, key });
    this.sink.itemCompleted({ item, key, status: "completed" });
  }

  #itemCompleted(parameters: unknown): void {
    const item = decodeThreadItem(decodeItemParameters(parameters)?.item);
    if (item === undefined) return;
    this.sink.itemCompleted({
      extension: extension(item.type),
      item: codexSessionItem(item),
      key: item.id,
      status: itemStatus(item),
    });
  }

  #itemStarted(parameters: unknown): void {
    // Item types outside the vocabulary (plans, compaction) do not decode.
    const item = decodeThreadItem(decodeItemParameters(parameters)?.item);
    if (item === undefined) return;
    this.sink.itemStarted({
      extension: extension(item.type),
      item: codexSessionItem(item),
      key: item.id,
    });
  }

  #summaryPart(parameters: unknown): void {
    const part = decodeSummaryPart(parameters);
    if (part !== undefined && part.summaryIndex > 0)
      this.sink.itemDelta({ key: part.itemId, text: "\n\n" });
  }

  #turnCompleted(): void {
    const usage = this.usage.turn();
    if (usage === undefined) return;
    const item: SessionItem = { kind: "usage", ...usage };
    const key = "codex.usage";
    this.sink.itemStarted({ item, key });
    this.sink.itemCompleted({ item, key, status: "completed" });
  }
}
