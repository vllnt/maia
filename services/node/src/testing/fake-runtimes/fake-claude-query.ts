import { appendFileSync } from "node:fs";

import type {
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

import type { ClaudeQueryFunction } from "../../harness/claude/index.js";

import { sdkArguments } from "./claude-sdk-arguments.js";

type QueryInput = Parameters<ClaudeQueryFunction>[0];
type Pulled = IteratorResult<SDKMessage, undefined>;

/** The line a continued turn's note holds; the stand-in answers it at once. */
const RESUME_MARKER = "Maia Node restarted, turn resumed";

/** The chunks Claude streams before it waits, mid-answer, for the Node to stop. */
export const STREAMED_CHUNKS = 10;

const done: Pulled = { done: true, value: undefined };

/** SDK messages use snake_case fields, so these frames come from entries. */
const frame = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries) as unknown as SDKMessage;

const streamEvent = (event: Record<string, unknown>): SDKMessage =>
  frame([
    ["event", event],
    ["parent_tool_use_id", JSON.parse("null")],
    ["session_id", "session_streaming"],
    ["type", "stream_event"],
    ["uuid", "00000000-0000-4000-8000-000000000010"],
  ]);

const openAnswer: readonly SDKMessage[] = [
  streamEvent({
    message: { content: [], id: "msg_stream", role: "assistant" },
    type: "message_start",
  }),
  streamEvent({
    ["content_block"]: { text: "", type: "text" },
    index: 0,
    type: "content_block_start",
  }),
];

const chunk = (index: number): SDKMessage =>
  streamEvent({
    delta: { text: `chunk ${String(index)};`, type: "text_delta" },
    index: 0,
    type: "content_block_delta",
  });

const answered = frame([
  ["is_error", false],
  ["num_turns", 1],
  ["result", "answered after the restart"],
  ["subtype", "success"],
  ["total_cost_usd", 0.01],
  ["type", "result"],
  ["usage", { ["input_tokens"]: 4, ["output_tokens"]: 3 }],
]);

const textOf = ({ message }: SDKUserMessage): string =>
  typeof message.content === "string"
    ? message.content
    : message.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");

/** Asks for the Claude process synchronously, as the Agent SDK does. */
const spawnClaude = ({ options }: QueryInput) => {
  const spawn = options.spawnClaudeCodeProcess;
  if (spawn === undefined) throw new Error("Maia must supply the spawner.");
  return spawn({
    args: ["--strict-mcp-config", ...sdkArguments(options)],
    command: options.pathToClaudeCodeExecutable ?? "",
    cwd: options.cwd,
    env: Object.fromEntries(Object.entries(options.env ?? {})),
    signal: new AbortController().signal,
  });
};

/**
 * One launch of the stand-in Claude. It streams `STREAMED_CHUNKS` chunks of
 * an answer to the first message it takes and then waits, the answer still
 * open, until the Node closes its prompt stream. It answers a resume note at
 * once.
 */
class StreamingClaude {
  readonly #input: QueryInput;
  readonly #log: string;
  readonly #prompts: AsyncIterator<SDKUserMessage>;
  readonly #queued: {
    readonly chunk?: number;
    readonly message: SDKMessage;
  }[] = [];

  constructor(input: QueryInput, log: string) {
    this.#input = input;
    this.#log = log;
    this.#prompts = input.prompt[Symbol.asyncIterator]();
  }

  async next(): Promise<Pulled> {
    const queued = this.#queued.shift();
    if (queued?.chunk !== undefined)
      appendFileSync(`${this.#log}.emitted`, `${String(queued.chunk)}\n`);
    if (queued !== undefined) return { done: false, value: queued.message };
    const taken = await this.#prompts.next();
    if (taken.done === true) return done;
    this.#take(taken.value);
    return this.next();
  }

  #take(message: SDKUserMessage): void {
    const text = textOf(message);
    const record = {
      resume: this.#input.options.resume,
      text,
      uuid: message.uuid,
    };
    appendFileSync(this.#log, `${JSON.stringify(record)}\n`);
    if (text.includes(RESUME_MARKER)) {
      this.#queued.push({ message: answered });
      return;
    }
    this.#queued.push(
      ...openAnswer.map((opening) => ({ message: opening })),
      ...Array.from({ length: STREAMED_CHUNKS }, (_, index) => ({
        chunk: index + 1,
        message: chunk(index + 1),
      })),
    );
  }
}

/**
 * A stand-in for the Agent SDK's `query` whose Claude streams a long answer
 * and answers a resume note. The stand-in writes one JSON line to `log` for
 * each message it takes (its text, its UUID and the thread the launch
 * reopened) and one line to `<log>.emitted` for each chunk it streams.
 */
export const fakeClaudeQuery =
  (log: string): ClaudeQueryFunction =>
  (input) => {
    const spawned = spawnClaude(input);
    const claude = new StreamingClaude(input, log);
    let inFlight: Promise<unknown> = Promise.resolve();
    const iterator = {
      next: () => {
        const pulled = claude.next();
        inFlight = pulled;
        return pulled;
      },
      return: () => inFlight.then(() => done),
      [Symbol.asyncIterator]: () => iterator,
    };
    return Object.assign(iterator, {
      close: () => spawned.kill("SIGTERM"),
      initializationResult: () =>
        Promise.resolve({ account: { subscriptionType: "Claude Max" } }),
      interrupt: () => Promise.resolve(),
    }) as unknown as Query;
  };
