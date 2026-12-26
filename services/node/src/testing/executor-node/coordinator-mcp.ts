import { fileURLToPath } from "node:url";

import {
  type Cause,
  Clock,
  Effect,
  Predicate,
  Queue,
  Ref,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

const cliBin = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const encoder = new TextEncoder();

/** One MCP request a coordinator made: what it cost and how long it took. */
export type CoordinatorStep = {
  /** The tool and its arguments, to tell a repeated poll from a new call. */
  readonly call?: string;
  readonly elapsedMs: number;
  readonly isError: boolean;
  readonly method: string;
  readonly responseBytes: number;
  readonly tool?: string;
};

export type CoordinatorToolResult = {
  readonly isError: boolean;
  /** The tool's JSON text, parsed. */
  readonly value: unknown;
};

const recordOf = (value: unknown): Readonly<Record<string, unknown>> => {
  if (!Predicate.isObject(value)) throw new Error("Expected a JSON object.");
  return value;
};

/** The single text content of a `tools/call` result, parsed. */
const toolValue = (result: Readonly<Record<string, unknown>>): unknown => {
  const content: unknown = result.content;
  if (!Array.isArray(content) || content.length !== 1)
    throw new Error("A tool result carries exactly one content item.");
  const [item]: readonly unknown[] = content;
  if (!Predicate.hasProperty(item, "text") || !Predicate.isString(item.text))
    throw new Error("A tool result is text.");
  return JSON.parse(item.text);
};

type StartInput = {
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly profile: string;
  /** A worker server; with a credential file, it reads its Session from that file as a Node launches it. */
  readonly worker?:
    boolean | { readonly credentialFile: string; readonly origin: string };
};

const workerArguments = (worker: StartInput["worker"]): readonly string[] => {
  if (worker === undefined || worker === false) return [];
  if (worker === true) return ["--worker"];
  return [
    "--worker",
    "--credential-file",
    worker.credentialFile,
    "--origin",
    worker.origin,
  ];
};

const serverArguments = (input: StartInput) => [
  cliBin,
  "--profile",
  input.profile,
  "mcp",
  ...workerArguments(input.worker),
];

/** The built CLI's `maia mcp` with standard input fed from a queue. */
const spawnServer = (input: StartInput) =>
  Effect.gen(function* () {
    const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const handle = yield* ChildProcess.make(
      process.execPath,
      serverArguments(input),
      {
        cwd: input.cwd,
        env: input.environment,
        extendEnv: false,
        forceKillAfter: "1 second",
        stderr: "ignore",
        stdin: Stream.fromQueue(stdin),
        stdout: "pipe",
      },
    );
    const lines = yield* Queue.unbounded<string>();
    yield* handle.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.trim() !== ""),
      Stream.runForEach((line) => Queue.offer(lines, line)),
      Effect.forkScoped,
    );
    return { exitCode: handle.exitCode, lines, stdin };
  });

type Server = Effect.Success<ReturnType<typeof spawnServer>>;

const sendLine = (server: Server, message: object) =>
  Queue.offer(
    server.stdin,
    encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`),
  );

const responseTo = (server: Server, id: number): Effect.Effect<string> =>
  Effect.flatMap(Queue.take(server.lines), (line) =>
    recordOf(JSON.parse(line)).id === id
      ? Effect.succeed(line)
      : responseTo(server, id),
  );

const responseResult = (line: string): Readonly<Record<string, unknown>> => {
  const response = recordOf(JSON.parse(line));
  return response.error === undefined
    ? recordOf(response.result)
    : {
        content: [
          {
            text: JSON.stringify({ protocolError: response.error }),
            type: "text",
          },
        ],
        isError: true,
      };
};

/** Sends one JSON-RPC request and records its cost as a step. */
const makeRequester = (server: Server) =>
  Effect.gen(function* () {
    const nextId = yield* Ref.make(1);
    const steps = yield* Ref.make<readonly CoordinatorStep[]>([]);
    const request = (method: string, parameters: object, tool?: string) =>
      Effect.gen(function* () {
        const id = yield* Ref.getAndUpdate(nextId, (value) => value + 1);
        const started = yield* Clock.currentTimeMillis;
        yield* sendLine(server, { id, method, params: parameters });
        const line = yield* responseTo(server, id).pipe(
          Effect.timeout("10 seconds"),
        );
        const elapsedMs = (yield* Clock.currentTimeMillis) - started;
        const result = responseResult(line);
        const step = {
          elapsedMs,
          isError: result.isError === true,
          method,
          responseBytes: Buffer.byteLength(line),
          ...(tool === undefined
            ? {}
            : { call: JSON.stringify(parameters), tool }),
        };
        yield* Ref.update(steps, (all) => [...all, step]);
        return result;
      });
    return { request, steps: Ref.get(steps) };
  });

/**
 * `maia mcp` from the built CLI as a child process, driven over standard I/O
 * the way Claude Code or Codex drives it: newline-delimited JSON-RPC, one
 * request at a time. `steps` holds the cost of every request.
 */
export const startCoordinatorMcp = (input: StartInput) =>
  Effect.gen(function* () {
    const server = yield* spawnServer(input);
    const { request, steps } = yield* makeRequester(server);
    yield* request("initialize", {
      capabilities: {},
      clientInfo: { name: "coordinator-test", version: "0" },
      protocolVersion: "2025-06-18",
    });
    yield* sendLine(server, { method: "notifications/initialized" });
    const call = (
      tool: string,
      arguments_: object = {},
    ): Effect.Effect<CoordinatorToolResult, Cause.TimeoutError> =>
      Effect.map(
        request("tools/call", { arguments: arguments_, name: tool }, tool),
        (result) => ({
          isError: result.isError === true,
          value: toolValue(result),
        }),
      );
    return {
      call,
      close: Queue.end(server.stdin).pipe(Effect.andThen(server.exitCode)),
      listTools: request("tools/list", {}),
      steps,
    };
  });
