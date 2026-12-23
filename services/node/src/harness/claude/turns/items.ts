import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  SessionItem,
  SessionItemExtension,
  SessionItemStatus,
} from "@maiaos/protocol";

import type { SessionItemSink } from "../../../session/stream/index.js";
import {
  type AssistantMessage,
  completedToolItem,
  MODEL_REJECTED,
  PROC_ENVIRON_RACE,
  RACE_SCAN_CHARACTERS,
  resultError,
  type ResultMessage,
  retryError,
  sandboxRaceMessage,
  type SandboxRaceNote,
  type StreamEvent,
  toolItem,
  toolResultText,
  usageItem,
  type UserMessage,
} from "../items/index.js";
export {
  failedExitCode,
  sandboxRaceMessage,
  type SandboxRaceNote,
} from "../items/index.js";
export {
  type ClaudeModelCall,
  claudeModelCall,
  claudeTurnUsage,
} from "../items/index.js";

const extension = (
  itemType: string,
  detail: Readonly<Record<string, number | string>> = {},
): SessionItemExtension => ({
  data: { itemType, ...detail },
  namespace: "claude",
});

/**
 * What a thinking block shows: Claude may return its full thinking, so a
 * record keeps this marker and the text's length, never the text.
 */
const THINKING: SessionItem = { kind: "reasoning", text: "Thinking…" };

const thinkingExtension = (characters: number) =>
  extension("thinking", { characters });

type OpenBlock = {
  characters: number;
  readonly key: string;
  readonly kind: "message" | "reasoning";
  started: boolean;
};

const ANSWER: SessionItem = { kind: "message", role: "assistant", text: "" };

/**
 * Reads one Claude Agent SDK conversation's messages and reports its items,
 * with their deltas, to the Session's stream. A thinking block becomes a
 * marker without its text; signatures and redacted thinking never reach the
 * stream. Maia's workers have no agent tool, so the stream ignores subagent
 * frames. It drops a frame it cannot read: the stream never affects a turn.
 */
export class ClaudeItemStream {
  /** The SDK's class of the API error an answer of this turn stood in for. */
  #apiError: unknown;
  #blocks = new Map<number, OpenBlock>();
  readonly #declined = new Set<string>();
  #errors = 0;
  #interrupted = false;
  #messages = 0;
  /** This turn streams partial messages, so whole blocks repeat them. */
  #partial = false;
  #prompts = 0;
  #results = 0;
  readonly #tools = new Map<
    string,
    { readonly item: SessionItem; readonly name: string }
  >();

  #raceReported = false;

  /**
   * `model`: the model the Session names, so a refusal of it says which.
   * `raceNote`: what a coding Session says when its sandbox hits the `/proc`
   * race; none where the race cannot happen.
   */
  constructor(
    private readonly sink: SessionItemSink,
    private readonly model?: string,
    private readonly raceNote?: SandboxRaceNote,
  ) {}

  /** The Maia guard refused this tool call. */
  declined(toolUseId: string): void {
    this.#declined.add(toolUseId);
  }

  /** Maia interrupted the turn, so its error result is no failure to show. */
  interrupted(): void {
    this.#interrupted = true;
  }

  /** Claude did not take the interrupt, so the turn's result counts again. */
  interruptFailed(): void {
    this.#interrupted = false;
  }

  /** The prompt Maia sent for the current turn. */
  prompted(text: string): void {
    this.#prompts += 1;
    this.#once(`claude.prompt.${String(this.#prompts)}`, {
      kind: "message",
      role: "user",
      text,
    });
  }

  observe(message: SDKMessage): void {
    try {
      this.#observe(message);
    } catch {
      /* A malformed frame loses its items, never the turn. */
    }
  }

  #observe(message: SDKMessage): void {
    if ("parent_tool_use_id" in message && message.parent_tool_use_id !== null)
      return;
    switch (message.type) {
      case "assistant":
        this.#assistant(message);
        return;
      case "result":
        this.#result(message);
        return;
      case "stream_event":
        this.#streamEvent(message.event);
        return;
      case "system":
        this.#system(message);
        return;
      case "user":
        this.#toolResults(message);
        return;
      case "auth_status":
      case "conversation_reset":
      case "prompt_suggestion":
      case "rate_limit_event":
      case "tool_progress":
      case "tool_use_summary":
    }
  }

  #system(message: Extract<SDKMessage, { type: "system" }>): void {
    if (message.subtype === "api_retry") this.#error(retryError(message), true);
    if (message.subtype === "permission_denied")
      this.#declined.add(message.tool_use_id);
  }

  /**
   * Claude sends one assistant frame per finished block, sharing the message
   * id, so a whole block takes its frame's key. An API error's stand-in
   * answer is no answer: the result reports it.
   */
  #assistant(message: AssistantMessage): void {
    if (message.error !== undefined) {
      this.#apiError = message.error;
      return;
    }
    message.message.content.forEach((block, index) => {
      if (block.type === "tool_use") {
        const item = toolItem(block.name, block.input);
        this.#tools.set(block.id, { item, name: block.name });
        this.sink.itemStarted({
          extension: extension("tool_use", { tool: block.name }),
          item,
          key: block.id,
        });
      } else if (!this.#partial)
        this.#wholeBlock(`${message.uuid}.${String(index)}`, block);
    });
  }

  /** Text or thinking that arrived without partial messages. */
  #wholeBlock(
    key: string,
    block: AssistantMessage["message"]["content"][number],
  ): void {
    if (block.type === "text" && block.text.length > 0)
      this.#once(
        key,
        { kind: "message", role: "assistant", text: block.text },
        extension("text"),
      );
    if (block.type === "thinking" && block.thinking.length > 0)
      this.#once(key, THINKING, thinkingExtension(block.thinking.length));
  }

  #streamEvent(event: StreamEvent): void {
    switch (event.type) {
      case "message_start":
        this.#partial = true;
        this.#messages += 1;
        this.#blocks = new Map();
        return;
      case "content_block_start":
        this.#blockStart(event.index, event.content_block.type);
        return;
      case "content_block_delta":
        this.#blockDelta(event.index, event.delta);
        return;
      case "content_block_stop":
        this.#blockStop(event.index);
        return;
      case "message_delta":
      case "message_stop":
    }
  }

  #blockStart(index: number, type: string): void {
    if (type === "text" || type === "thinking")
      this.#blocks.set(index, {
        characters: 0,
        key: `claude.stream.${String(this.#messages)}.${String(index)}`,
        kind: type === "text" ? "message" : "reasoning",
        started: false,
      });
  }

  /** Text streams and thinking counts; signatures and tool input never stream. */
  #blockDelta(
    index: number,
    delta: Extract<StreamEvent, { type: "content_block_delta" }>["delta"],
  ): void {
    if (delta.type === "text_delta") this.#delta(index, delta.text);
    if (delta.type === "thinking_delta") this.#delta(index, delta.thinking);
  }

  #blockStop(index: number): void {
    const block = this.#blocks.get(index);
    this.#blocks.delete(index);
    if (block?.started !== true) return;
    this.sink.itemCompleted({
      ...(block.kind === "message"
        ? { extension: extension("text"), item: ANSWER }
        : { extension: thinkingExtension(block.characters), item: THINKING }),
      key: block.key,
      status: "completed",
    });
  }

  /** A block starts with its first visible text: omitted thinking shows nothing. */
  #delta(index: number, text: string): void {
    const block = this.#blocks.get(index);
    if (block === undefined || text.length === 0) return;
    if (!block.started) {
      block.started = true;
      this.sink.itemStarted({
        ...(block.kind === "message"
          ? { extension: extension("text"), item: ANSWER }
          : { extension: extension("thinking"), item: THINKING }),
        key: block.key,
      });
    }
    if (block.kind === "reasoning") block.characters += text.length;
    else this.sink.itemDelta({ key: block.key, text });
  }

  /** A message carrying one result carries that result's structure too. */
  #toolResults(message: UserMessage): void {
    const { content } = message.message;
    if (typeof content === "string") return;
    const results = content.flatMap((block) =>
      block.type === "tool_result" ? [block] : [],
    );
    results.forEach((block) => {
      const tool = this.#tools.get(block.tool_use_id);
      if (tool === undefined) return;
      this.#tools.delete(block.tool_use_id);
      const status = this.#toolStatus(block.tool_use_id, block.is_error);
      const output = toolResultText(block.content);
      this.sink.itemCompleted({
        extension: extension("tool_use", { tool: tool.name }),
        item: completedToolItem(tool.item, {
          failed: status === "failed",
          output,
          structured:
            results.length === 1 ? message.tool_use_result : undefined,
        }),
        key: block.tool_use_id,
        status,
      });
      if (status === "failed") this.#sandboxRace(output);
    });
  }

  /** Says once per Session why its sandbox fails commands on the `/proc` race. */
  #sandboxRace(output: string): void {
    if (
      this.raceNote === undefined ||
      this.#raceReported ||
      !PROC_ENVIRON_RACE.test(output.slice(0, RACE_SCAN_CHARACTERS))
    )
      return;
    this.#raceReported = true;
    this.#once("claude.sandbox_race", {
      kind: "error",
      message: sandboxRaceMessage(this.raceNote),
      retrying: false,
    });
  }

  #toolStatus(
    toolUseId: string,
    isError: boolean | undefined,
  ): SessionItemStatus {
    if (this.#declined.has(toolUseId)) return "declined";
    return isError === true ? "failed" : "completed";
  }

  #result(result: ResultMessage): void {
    const error = this.#interrupted
      ? undefined
      : resultError(result, this.#apiError);
    if (error !== undefined)
      this.#error(
        error === MODEL_REJECTED && this.model !== undefined
          ? `Claude's API does not serve model '${this.model.length > 64 ? `${this.model.slice(0, 63)}…` : this.model}'.`
          : error,
        false,
      );
    this.#results += 1;
    this.#once(`claude.usage.${String(this.#results)}`, usageItem(result));
    this.#apiError = undefined;
    this.#blocks = new Map();
    this.#declined.clear();
    this.#interrupted = false;
    this.#partial = false;
    this.#tools.clear();
  }

  #error(message: string, retrying: boolean): void {
    this.#errors += 1;
    this.#once(`claude.error.${String(this.#errors)}`, {
      kind: "error",
      message,
      retrying,
    });
  }

  /** Reports an item that is whole the moment Claude reports it. */
  #once(key: string, item: SessionItem, tagged?: SessionItemExtension): void {
    const tag = tagged === undefined ? {} : { extension: tagged };
    this.sink.itemStarted({ ...tag, item, key });
    this.sink.itemCompleted({ ...tag, item, key, status: "completed" });
  }
}
