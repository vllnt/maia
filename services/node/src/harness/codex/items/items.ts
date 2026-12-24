import type { SessionItem, TurnTokenUsage } from "@maiaos/protocol";

import type { SessionItemSink } from "../../../session/stream/index.js";
import type { CodexRpcRecord } from "../session-channel/index.js";
import { codexErrorNotification } from "../session-protocol/index.js";

import { codexSessionItem, extension, itemStatus } from "./convert.js";
import {
  decodeDelta,
  decodeError,
  decodeItemParameters,
  decodeSummaryPart,
  decodeThreadItem,
} from "./schema.js";
import {
  type Context,
  contextOf,
  decodeTokenUsage,
  difference,
  subtract,
  type TokenBreakdown,
} from "./usage.js";
export { codexSessionItem } from "./convert.js";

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
