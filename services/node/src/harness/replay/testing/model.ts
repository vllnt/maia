import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath, URL } from "node:url";

import { Effect, Schema } from "effect";

import { PROMPT_MARKER } from "../../../../scripts/harness-fixture-scan.mjs";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_QUESTION_MARKER,
  FAKE_EXECUTOR_TOOL_MARKER,
} from "../../../testing/test-echo/index.js";

/** The model name a recording runs on; no model service knows it. */
export const SCRIPTED_MODEL = "scripted";

/** The file of the recording's worktree that the scripted tool call reads. */
export const SCRIPTED_FILE = "README.md";

/**
 * The model side of a recording: a loopback server that answers each vendor
 * CLI in its own wire protocol from the scenario's prompt alone. It uses no
 * account, key or model service, and a replay never starts it.
 */
export type ScriptedModel = {
  readonly baseUrl: string;
  /** Lets a held reply end, as a model does once it has said what it had. */
  readonly release: () => void;
};

/** What the scenario's prompt asks the model to do. */
type Move = "hold" | "question" | "text" | "tool";

const replySchema = Schema.Struct({
  /** Sent at once. */
  head: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  /** Sent after the head, or once the recording releases a held reply. */
  tail: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

const movesSchema = Schema.Struct({
  hold: replySchema,
  question: replySchema,
  text: replySchema,
  tool: replySchema,
});

/** The replies that differ for Pi's tools on the messages protocol: its question and its `read`. */
const piSchema = Schema.Struct({ question: replySchema, tool: replySchema });

const decodeScript = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      messages: movesSchema,
      pi: piSchema,
      responses: movesSchema,
    }),
  ),
);

/** The events of each reply in each protocol; `{call}` and `{worktree}` stand for a run's values. */
const SCRIPT = readFileSync(
  fileURLToPath(new URL("scripted-model.json", import.meta.url)),
  "utf8",
);

/** The path each protocol posts a turn to. */
const PROTOCOLS = [
  ["/v1/messages", "messages"],
  ["/v1/responses", "responses"],
] as const;

type State = {
  calls: number;
  /** Ends the reply the model holds, if it holds one. */
  release: () => void;
  readonly worktree: string;
};

const nothing = (): void => undefined;

const moveOf = (prompt: string, answersTool: boolean): Move => {
  if (answersTool) return "text";
  if (prompt.includes(FAKE_EXECUTOR_HOLD_MARKER)) return "hold";
  if (prompt.includes(FAKE_EXECUTOR_TOOL_MARKER)) return "tool";
  return prompt.includes(FAKE_EXECUTOR_QUESTION_MARKER) ? "question" : "text";
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

/** The text of a message's content, and whether it carries a tool's result. */
const contentOf = (content: unknown) => {
  const parts = listOf(content).filter((part) => isRecord(part));
  return {
    answersTool: parts.some(({ type }) => type === "tool_result"),
    text:
      typeof content === "string"
        ? content
        : parts
            .map(({ text }) => (typeof text === "string" ? text : ""))
            .join(""),
  };
};

/**
 * What the last thing a person or a tool said asks for, in either protocol. A
 * CLI may add its own notes after it, under another role.
 */
const moveFor = (body: Readonly<Record<string, unknown>>): Move => {
  const last = [...listOf(body.messages), ...listOf(body.input)]
    .filter((entry) => isRecord(entry))
    .findLast(
      ({ role, type }) => role === "user" || type === "function_call_output",
    );
  if (last === undefined || last.type === "function_call_output") return "text";
  const { answersTool, text } = contentOf(last.content);
  /* A CLI may join an interrupted prompt to the next one: the last prompt decides. */
  const latest = text.lastIndexOf(PROMPT_MARKER);
  return moveOf(latest === -1 ? text : text.slice(latest), answersTool);
};

/** Whether the CLI offers Pi's tools: the Maia agent calls its question tool `question`. */
const offersPiQuestion = (body: Readonly<Record<string, unknown>>) =>
  listOf(body.tools).some((tool) => isRecord(tool) && tool.name === "question");

const sse = (events: readonly Readonly<Record<string, unknown>>[]) =>
  events
    .map(
      (event) =>
        `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`,
    )
    .join("");

const readBody = (request: IncomingMessage) =>
  new Promise<Readonly<Record<string, unknown>>>((resolve) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const parsed: unknown = JSON.parse(
        Buffer.concat(chunks).toString("utf8") || "{}",
      );
      resolve(isRecord(parsed) ? parsed : {});
    });
  });

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, { ["content-type"]: "application/json" });
  response.end(JSON.stringify(value));
};

/** Streams one reply; a held one keeps its tail until the recording releases it. */
const stream = (
  state: State,
  response: ServerResponse,
  reply: typeof replySchema.Type & { readonly held: boolean },
) => {
  response.writeHead(200, { ["content-type"]: "text/event-stream" });
  response.write(sse(reply.head));
  if (!reply.held) {
    response.end(sse(reply.tail));
    return;
  }
  state.release = () => {
    state.release = nothing;
    if (!response.writableEnded) response.end(sse(reply.tail));
  };
};

const answer = async (
  state: State,
  request: IncomingMessage,
  response: ServerResponse,
) => {
  const path = (request.url ?? "").split("?")[0] ?? "";
  const body = await readBody(request);
  if (path.endsWith("/count_tokens")) {
    json(response, 200, { ["input_tokens"]: 10 });
    return;
  }
  const protocol = PROTOCOLS.find(([suffix]) => path.endsWith(suffix))?.[1];
  if (protocol === undefined) {
    json(response, 404, { error: { message: "not found" } });
    return;
  }
  state.calls += 1;
  const move = moveFor(body);
  const script = decodeScript(
    SCRIPT.replaceAll("{call}", String(state.calls)).replaceAll(
      "{worktree}",
      state.worktree,
    ),
  );
  const moves =
    protocol === "messages" && offersPiQuestion(body)
      ? { ...script.messages, ...script.pi }
      : script[protocol];
  stream(state, response, { ...moves[move], held: move === "hold" });
};

const start = async (worktree: string) => {
  const state: State = { calls: 0, release: nothing, worktree };
  const server = createServer((request, response) => {
    void answer(state, request, response);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("The scripted model has no TCP address.");
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
    model: {
      baseUrl: `http://127.0.0.1:${String(address.port)}`,
      release: () => {
        state.release();
      },
    } satisfies ScriptedModel,
  };
};

/** Serves the scripted model on loopback for the scope; `worktree` is where its tool call reads. */
export const scriptedModel = (worktree: string) =>
  Effect.acquireRelease(
    Effect.promise(() => start(worktree)),
    ({ close }) => Effect.promise(close),
  ).pipe(Effect.map(({ model }) => model));
