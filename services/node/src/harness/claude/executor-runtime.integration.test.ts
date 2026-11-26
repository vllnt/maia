import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { Connection, ProjectInstructions, Turn } from "@maiaos/protocol";
import { Deferred, Effect, Option } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { goalDeliveryFor, type GoalRecord } from "../../goal/index.js";
import { projectInstructionsDeliveryFor } from "../../project-instructions/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import { makeClaudeExecutorRuntime } from "./executor-runtime.js";
import type {
  ClaudeExecutorDependencies,
  ClaudeQueryFunction,
} from "./session.js";
import { DRIVER_SOURCE } from "./testing/driver-sources.js";

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-claude-goal-")),
  );
  driverPath = join(directory, "claude-driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

/** SDK messages use snake_case fields, so these fixtures come from entries. */
const sdkMessage = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries) as unknown as SDKMessage;

const settled = sdkMessage([
  ["is_error", false],
  ["num_turns", 1],
  ["result", "recorded"],
  ["subtype", "success"],
  ["total_cost_usd", 0.01],
  ["type", "result"],
  [
    "usage",
    Object.fromEntries([
      ["cache_creation_input_tokens", 0],
      ["cache_read_input_tokens", 0],
      ["input_tokens", 1],
      ["output_tokens", 1],
    ]),
  ],
]);

/**
 * An async iterator of SDK messages built without loop statements: it records
 * each prompt and settles it at once. Like the SDK's async generator,
 * `return()` waits for the `next()` in flight.
 */
const recordingMessages = (
  prompt: AsyncIterable<SDKUserMessage>,
  received: string[],
) => {
  const prompts = prompt[Symbol.asyncIterator]();
  const queued: SDKMessage[] = [];
  const pull = async (): Promise<IteratorResult<SDKMessage, undefined>> => {
    const message = queued.shift();
    if (message !== undefined) return { done: false, value: message };
    const turn = await prompts.next();
    if (turn.done === true) return { done: true, value: undefined };
    received.push(String(turn.value.message.content));
    queued.push(settled);
    return pull();
  };
  let inFlight: Promise<unknown> = Promise.resolve();
  const next = () => {
    const pulled = pull();
    inFlight = pulled;
    return pulled;
  };
  const iterator = {
    next,
    return: () =>
      inFlight.then(() => ({ done: true as const, value: undefined })),
    [Symbol.asyncIterator]: () => iterator,
  };
  return iterator;
};

/** Asks for its process synchronously, as the Agent SDK does, and records the prompts it gets. */
const recordingQuery =
  (received: string[]): ClaudeQueryFunction =>
  ({ options, prompt }) => {
    const spawn = options.spawnClaudeCodeProcess;
    if (spawn === undefined) throw new Error("Maia must supply the spawner.");
    const spawned = spawn({
      args: [
        "--strict-mcp-config",
        `--setting-sources=${(options.settingSources ?? []).join(",")}`,
        ...(options.permissionMode === undefined
          ? []
          : ["--permission-mode", options.permissionMode]),
        ...(options.canUseTool === undefined
          ? []
          : ["--permission-prompt-tool", "stdio"]),
        ...(options.sessionId === undefined
          ? []
          : [`--session-id=${options.sessionId}`]),
        ...(options.disallowedTools === undefined
          ? []
          : ["--disallowedTools", options.disallowedTools.join(",")]),
      ],
      command: options.pathToClaudeCodeExecutable ?? "",
      cwd: options.cwd,
      env: Object.fromEntries([
        ...Object.entries(options.env ?? {}),
        ["ANTHROPIC_API_KEY", "must-not-reach-claude"],
        ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
      ]),
      signal: new AbortController().signal,
    });
    return Object.assign(recordingMessages(prompt, received), {
      close: () => spawned.kill("SIGTERM"),
      initializationResult: () =>
        Promise.resolve({ account: { subscriptionType: "Claude Max" } }),
      interrupt: () => Promise.resolve(),
    }) as unknown as Query;
  };

const connection = (root: string): Connection => ({
  configRoot: { kind: "maia-managed", path: join(root, "account") },
  connectionId: "connection_claude",
  createdAt: "2026-09-29T20:00:00.000Z",
  executor: "claude-code",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "claude-work",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-09-29T20:00:00.000Z",
});

const queuedTurn = (id: string): Turn => ({
  createdAt: "2026-11-22T10:00:00.000Z",
  id,
  input: { text: "review the diff", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_claude",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-11-22T10:00:00.000Z",
});

const goalRecord = (revision: string, text?: string): GoalRecord => ({
  goal:
    text === undefined
      ? undefined
      : {
          budget: Option.getOrNull(Option.none()),
          digest: `sha256:${"a".repeat(64)}`,
          dod: [],
          revision,
          sessionId: "session_claude",
          setAt: "2026-11-22T10:00:00.000Z",
          state: "active",
          text,
        },
  revision,
  sessionId: "session_claude",
});

const activation = (
  root: string,
): Omit<ExecutorSessionActivationInput, "turns"> => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_claude_session",
  executor: { connectionId: "connection_claude", kind: "claude-code" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" },
  runtimeDirectory: join(root, "0".repeat(16)),
  sessionId: "session_claude",
  workingDirectory: directory,
  workspaceId: "workspace_claude",
});

/** The approved executable: it runs the stand-in, so the command line holds the SDK's flags alone. */
const setup = async (received: string[]) => {
  const root = await mkdtemp(join(directory, "session-"));
  const claude = join(root, "claude");
  await writeFile(
    claude,
    `#!/bin/sh\nunset PWD\nexec '${process.execPath}' '${driverPath}' '${join(root, "launch.json")}' "$@"\n`,
    { encoding: "utf8", mode: 0o700 },
  );
  const dependencies: ClaudeExecutorDependencies = {
    environment: Object.fromEntries([
      ["ANTHROPIC_API_KEY", "ambient-key"],
      ["HOME", "/home/maia"],
      ["PATH", "/usr/bin:/bin"],
    ]),
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    query: recordingQuery(received),
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: () => Effect.void,
    resolveExecutable: () => Effect.succeed({ executable: claude }),
    sessionCredential: () =>
      Effect.succeed({
        ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
        ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
      }),
  };
  return { dependencies, root };
};

/**
 * Runs one queued turn per entry through the Claude Code runtime. Each entry
 * is the goal the Session holds when the runtime claims its turn. Returns the
 * prompts the Agent SDK received.
 */
const promptsWith = async (
  goals: readonly (GoalRecord | undefined)[],
  instructions?: ProjectInstructions,
) => {
  const received: string[] = [];
  const { dependencies, root } = await setup(received);
  const pending = goals.map((record, index) => ({
    record,
    turn: queuedTurn(`turn_${String(index + 1)}`),
  }));
  let current: GoalRecord | undefined;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const finished = yield* Deferred.make<true>();
        const runtime = yield* makeClaudeExecutorRuntime(dependencies);
        yield* runtime.activateSession({
          ...activation(root),
          turnContext: [
            {
              name: "project-instructions",
              read: (delivered) =>
                Effect.sync(() =>
                  projectInstructionsDeliveryFor(instructions, delivered),
                ),
            },
            {
              name: "goal",
              read: (delivered) =>
                Effect.sync(() => goalDeliveryFor(current, delivered)),
            },
          ],
          turns: {
            beforeDispatch: () => Effect.void,
            claimNext: () =>
              Effect.suspend(() => {
                const next = pending.shift();
                if (next === undefined)
                  return Deferred.succeed(finished, true).pipe(Effect.as(next));
                current = next.record;
                return Effect.succeed(next.turn);
              }),
            onCompleted: () => Effect.void,
            onFailed: () => Effect.void,
            onInterrupted: () => Effect.void,
            onStarted: () => Effect.void,
          },
        });
        yield* Deferred.await(finished).pipe(Effect.timeout("10 seconds"));
      }),
    ),
  );
  return received;
};

describe("goal delivery to a Claude Code activation", () => {
  it("hands the Agent SDK the goal with the first turn, then only a changed revision, then one cleared block", async () => {
    const prompts = await promptsWith([
      goalRecord("1", "Ship the slice."),
      goalRecord("1", "Ship the slice."),
      goalRecord("2", "Ship the slice and its docs."),
      goalRecord("3"),
      goalRecord("3"),
    ]);
    expect(prompts).toEqual([
      '<maia-goal revision="1">\nShip the slice.\n</maia-goal>\n\nreview the diff',
      "review the diff",
      '<maia-goal revision="2">\nShip the slice and its docs.\n</maia-goal>\n\nreview the diff',
      '<maia-goal revision="3" cleared="true"></maia-goal>\n\nreview the diff',
      "review the diff",
    ]);
  });

  it("leaves the turn text unchanged for a Session that never had a goal", async () => {
    expect(await promptsWith([undefined, undefined])).toEqual([
      "review the diff",
      "review the diff",
    ]);
  });
});

describe("Project instructions delivery to a Claude Code activation", () => {
  it("hands the Agent SDK the Project instructions ahead of the goal with the first turn, and neither again", async () => {
    const prompts = await promptsWith(
      [goalRecord("1", "Ship the slice."), goalRecord("1", "Ship the slice.")],
      {
        digest: `sha256:${"b".repeat(64)}`,
        projectId: "project_01",
        revision: "1",
        text: "Run the tests.",
        updatedAt: "2026-11-23T10:00:00.000Z",
      },
    );
    expect(prompts).toEqual([
      '<maia-project-instructions project="project_01" revision="1">\nRun the tests.\n</maia-project-instructions>\n\n<maia-goal revision="1">\nShip the slice.\n</maia-goal>\n\nreview the diff',
      "review the diff",
    ]);
  });
});
