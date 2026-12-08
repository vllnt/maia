import { appendFileSync } from "node:fs";

import type {
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

import { sdkNull } from "../sdk-values.js";
import type { ClaudeQueryFunction } from "../session.js";

import { promptEcho, successResult } from "./sdk-frames.js";
import { sdkArguments, sdkMessage } from "./session-fixture.js";

/** The line a continued turn's note holds; the stand-in answers it at once. */
const RESUME_MARKER = "Maia Node restarted, turn resumed";

const CHUNK_MILLISECONDS = 100;

const done: IteratorResult<SDKMessage, undefined> = {
  done: true,
  value: undefined,
};

const textOf = (message: SDKUserMessage): string => {
  const { content } = message.message;
  if (typeof content === "string") return content;
  return content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
};

const streamEvent = (event: Record<string, unknown>): SDKMessage =>
  sdkMessage([
    ["event", event],
    ["parent_tool_use_id", sdkNull],
    ["session_id", "session_streaming"],
    ["type", "stream_event"],
    ["uuid", "00000000-0000-4000-8000-000000000010"],
  ]);

const openStream: readonly SDKMessage[] = [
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

const chunkEvent = (chunk: number): SDKMessage =>
  streamEvent({
    delta: { text: `chunk ${String(chunk)};`, type: "text_delta" },
    index: 0,
    type: "content_block_delta",
  });

const pause = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, CHUNK_MILLISECONDS);
  });

/** Asks for the Claude process synchronously, as the Agent SDK does. */
const spawnClaude = (
  options: Parameters<ClaudeQueryFunction>[0]["options"],
) => {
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
 * A stand-in for the Agent SDK whose Claude streams a long answer, one chunk
 * at a time, to the first message it takes, and answers a resume note at
 * once. Each message it takes is appended to `log` as one JSON line: its
 * text, its UUID and the thread it reopened; each chunk it streams appends a
 * line to `<log>.emitted`.
 */
export const streamingClaudeQuery =
  (log: string): ClaudeQueryFunction =>
  ({ options, prompt }) => {
    const spawned = spawnClaude(options);
    const prompts = prompt[Symbol.asyncIterator]();
    const queued: SDKMessage[] = [];
    const state = { chunk: 0, closed: false, streaming: false };
    const take = (message: SDKUserMessage): void => {
      const text = textOf(message);
      appendFileSync(
        log,
        `${JSON.stringify({ resume: options.resume, text, uuid: message.uuid })}\n`,
      );
      queued.push(promptEcho(text));
      if (text.includes(RESUME_MARKER))
        queued.push(successResult("answered after the restart", 4));
      else {
        queued.push(...openStream);
        state.streaming = true;
      }
    };
    const pull = async (): Promise<IteratorResult<SDKMessage, undefined>> => {
      const message = queued.shift();
      if (message !== undefined) return { done: false, value: message };
      if (state.closed) return done;
      if (state.streaming) {
        await pause();
        if (state.closed) return done;
        state.chunk += 1;
        appendFileSync(`${log}.emitted`, `${String(state.chunk)}\n`);
        return { done: false, value: chunkEvent(state.chunk) };
      }
      const turn = await prompts.next();
      if (turn.done === true) return done;
      take(turn.value);
      return pull();
    };
    let inFlight: Promise<unknown> = Promise.resolve();
    const iterator = {
      next: () => {
        const pulled = pull();
        inFlight = pulled;
        return pulled;
      },
      return: () => inFlight.then(() => done),
      [Symbol.asyncIterator]: () => iterator,
    };
    return Object.assign(iterator, {
      close: () => {
        state.closed = true;
        spawned.kill("SIGTERM");
      },
      initializationResult: () =>
        Promise.resolve({ account: { subscriptionType: "Claude Max" } }),
      interrupt: () => Promise.resolve(),
    }) as unknown as Query;
  };
