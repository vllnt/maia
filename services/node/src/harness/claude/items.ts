import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  SessionItem,
  SessionItemExtension,
  SessionItemStatus,
  TurnTokenUsage,
} from "@maiaos/protocol";
import { Predicate, Schema } from "effect";

import type { SessionItemSink } from "../../session/stream/index.js";

type AssistantMessage = Extract<SDKMessage, { type: "assistant" }>;
type StreamEvent = Extract<SDKMessage, { type: "stream_event" }>["event"];
type ResultMessage = Extract<SDKMessage, { type: "result" }>;
type UserMessage = Extract<SDKMessage, { type: "user" }>;

const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

/** A string field of a tool's input, which Claude names in snake case. */
const stringField = (input: unknown, name: string): string | undefined => {
  const value = Predicate.isObject(input)
    ? Reflect.get(input, name)
    : undefined;
  return typeof value === "string" ? value : undefined;
};

const pathFields = new Map([
  ["Edit", "file_path"],
  ["NotebookEdit", "notebook_path"],
  ["Write", "file_path"],
]);
const hunkSchema = Schema.Struct({
  lines: Schema.Array(Schema.String),
  newLines: Schema.Number,
  newStart: Schema.Number,
  oldLines: Schema.Number,
  oldStart: Schema.Number,
});
/** The structured result of Edit (no `type`) and Write (`create` or `update`). */
const decodeFileOutput = decodeWith(
  Schema.Struct({
    content: Schema.optional(Schema.String),
    filePath: Schema.String,
    structuredPatch: Schema.Array(hunkSchema),
    type: Schema.optional(Schema.Literals(["create", "update"])),
  }),
);
const decodeTextPart = decodeWith(
  Schema.Struct({ text: Schema.String, type: Schema.Literal("text") }),
);

type FileOutput = NonNullable<ReturnType<typeof decodeFileOutput>>;

const unifiedDiff = (output: FileOutput): string | undefined => {
  if (output.structuredPatch.length === 0)
    return output.type === "create" ? output.content : undefined;
  return output.structuredPatch
    .map(
      (hunk) =>
        `@@ -${String(hunk.oldStart)},${String(hunk.oldLines)} +${String(hunk.newStart)},${String(hunk.newLines)} @@\n${hunk.lines.join("\n")}\n`,
    )
    .join("");
};

const fileChange = (path: string): SessionItem => ({
  changes: [{ change: "update", path }],
  kind: "file_change",
});

/** Bash is a command, the editors a file change, any other tool a call. */
const toolItem = (name: string, input: unknown): SessionItem => {
  const command = name === "Bash" ? stringField(input, "command") : undefined;
  if (command !== undefined) return { command, kind: "command" };
  const pathField = pathFields.get(name);
  const path =
    pathField === undefined ? undefined : stringField(input, pathField);
  if (path !== undefined && path.length > 0) return fileChange(path);
  return {
    ...(input === undefined ? {} : { arguments: JSON.stringify(input) }),
    kind: "tool_call",
    name,
  };
};

/** The text a tool result shows the model, without images or documents. */
const toolResultText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      const text = decodeTextPart(part);
      return text === undefined ? [] : [text.text];
    })
    .join("\n");
};

/**
 * Claude's Bash puts a failed command's status on the first line of its
 * result, as `Exit code N`. A plain number from 0 to 255 counts.
 */
const EXIT_CODE_LINE = /^Exit code (0|[1-9]\d{0,2})(?:\r?\n|$)/u;
const MAX_EXIT_CODE = 255;

export const failedExitCode = (output: string) => {
  const code = Number(EXIT_CODE_LINE.exec(output)?.[1] ?? Number.NaN);
  return code <= MAX_EXIT_CODE ? { exitCode: code } : {};
};

/** An editor's result: the real path and diff, when its structured output reads. */
const completedFileChange = (item: SessionItem, structured: unknown) => {
  const file = decodeFileOutput(structured);
  if (file === undefined) return item;
  const diff = unifiedDiff(file);
  return {
    changes: [
      {
        change: file.type === "create" ? "add" : "update",
        ...(diff === undefined || diff.length === 0 ? {} : { diff }),
        path: file.filePath,
      },
    ],
    kind: "file_change",
  } satisfies SessionItem;
};

const completedToolItem = (
  item: SessionItem,
  result: {
    readonly failed: boolean;
    readonly output: string;
    readonly structured: unknown;
  },
): SessionItem => {
  const { failed, output, structured } = result;
  const withOutput = output.length === 0 ? {} : { output };
  if (item.kind === "command")
    return {
      ...item,
      ...withOutput,
      ...(failed ? failedExitCode(output) : {}),
    };
  if (item.kind === "tool_call") return { ...item, ...withOutput };
  return item.kind === "file_change"
    ? completedFileChange(item, structured)
    : item;
};

/** A token count Claude reported, or zero; the adapter never throws. */
const tokens = (usage: unknown, name: string): number => {
  const value = Predicate.isObject(usage)
    ? Reflect.get(usage, name)
    : undefined;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.round(value))
    : 0;
};

/**
 * Claude reports input tokens without its cache reads and writes; the
 * vocabulary, like Codex, counts them in. Thinking tokens are part of output.
 */
const usageTokens = (usage: unknown) => {
  const cached = tokens(usage, "cache_read_input_tokens");
  const input =
    tokens(usage, "input_tokens") +
    tokens(usage, "cache_creation_input_tokens") +
    cached;
  const output = tokens(usage, "output_tokens");
  return {
    cachedInputTokens: cached,
    inputTokens: input,
    outputTokens: output,
    reasoningOutputTokens: 0,
    totalTokens: input + output,
  };
};

/** The result's `num_turns`: the model round-trips within one turn, when reported. */
const modelCalls = (result: ResultMessage) => {
  const count: unknown = Reflect.get(result, "num_turns");
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? { modelCallCount: count }
    : {};
};

/** A turn's tokens and model calls from its result; nothing without usage. */
export const claudeTurnUsage = (
  result: ResultMessage,
): TurnTokenUsage | undefined => {
  const usage: unknown = Reflect.get(result, "usage");
  return Predicate.isObject(usage)
    ? { ...usageTokens(usage), ...modelCalls(result) }
    : undefined;
};

const usageItem = (result: ResultMessage): SessionItem => ({
  kind: "usage",
  ...usageTokens(Reflect.get(result, "usage")),
  ...modelCalls(result),
});

const ACCOUNT_REFUSED =
  "Claude refused the account: check its sign-in, plan and billing.";
const INVALID_REQUEST = "Claude's API refused the request as invalid.";
const OVERLOADED = "Claude's API is overloaded or unavailable.";
const RATE_LIMITED = "Claude's API rate limit was reached.";
const UNRECOGNISED = "Claude reported an error Maia does not recognise.";

/**
 * Claude's API error classes, by the SDK's name or the HTTP status, in
 * Maia's words. Claude's own error text can echo a key, so no item keeps it.
 */
const API_ERRORS = new Map<unknown, string>([
  [400, INVALID_REQUEST],
  [401, ACCOUNT_REFUSED],
  [402, ACCOUNT_REFUSED],
  [403, ACCOUNT_REFUSED],
  [404, INVALID_REQUEST],
  [413, INVALID_REQUEST],
  [429, RATE_LIMITED],
  [500, OVERLOADED],
  [502, OVERLOADED],
  [503, OVERLOADED],
  [504, OVERLOADED],
  [529, OVERLOADED],
  ["account_on_hold", ACCOUNT_REFUSED],
  ["authentication_failed", ACCOUNT_REFUSED],
  ["billing_error", ACCOUNT_REFUSED],
  ["cloud_credential_error", ACCOUNT_REFUSED],
  ["invalid_request", INVALID_REQUEST],
  ["model_not_found", INVALID_REQUEST],
  ["oauth_org_not_allowed", ACCOUNT_REFUSED],
  ["overloaded", OVERLOADED],
  ["rate_limit", RATE_LIMITED],
  ["server_error", OVERLOADED],
  ["verification_required", ACCOUNT_REFUSED],
]);

/** A result's error subtype in Maia's words. */
const RESULT_ERRORS = new Map<unknown, string>([
  ["error_during_execution", "Claude Code failed during the turn."],
  ["error_max_budget_usd", "Claude reached the turn's budget."],
  [
    "error_max_structured_output_retries",
    "Claude could not produce the required structured output.",
  ],
  ["error_max_turns", "Claude reached the turn's limit of model calls."],
]);

/** A retry count of at most three digits; `?` for any other value. */
const retryCount = (value: unknown) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 999
    ? String(value)
    : "?";

const retryError = (message: Extract<SDKMessage, { type: "system" }>) =>
  `${
    API_ERRORS.get(Reflect.get(message, "error")) ??
    API_ERRORS.get(Reflect.get(message, "error_status")) ??
    UNRECOGNISED
  } Retry ${retryCount(Reflect.get(message, "attempt"))} of ${retryCount(Reflect.get(message, "max_retries"))}.`;

/**
 * The turn's error: the result's own HTTP status or subtype first, then the
 * API error an answer of the turn stood in for.
 */
const resultError = (
  result: ResultMessage,
  apiError: unknown,
): string | undefined =>
  result.subtype === "success" && !result.is_error
    ? undefined
    : (API_ERRORS.get(Reflect.get(result, "api_error_status")) ??
      RESULT_ERRORS.get(result.subtype) ??
      API_ERRORS.get(apiError) ??
      UNRECOGNISED);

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

  constructor(private readonly sink: SessionItemSink) {}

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
      this.sink.itemCompleted({
        extension: extension("tool_use", { tool: tool.name }),
        item: completedToolItem(tool.item, {
          failed: status === "failed",
          output: toolResultText(block.content),
          structured:
            results.length === 1 ? message.tool_use_result : undefined,
        }),
        key: block.tool_use_id,
        status,
      });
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
    if (error !== undefined) this.#error(error, false);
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
