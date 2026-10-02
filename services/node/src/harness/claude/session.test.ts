import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import type {
  Query,
  SDKMessage,
  SDKUserMessage,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { Connection, Turn } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  type ClaudeExecutorDependencies,
  type ClaudeQueryFunction,
  openClaudeConversation,
} from "./session.js";

// A stand-in for the claude binary: echoes each stdin line and records its launch.
const DRIVER_SOURCE = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [log] = process.argv.slice(2);
writeFileSync(log, JSON.stringify({ argv: process.argv.slice(3), cwd: process.cwd(), env: process.env }));
createInterface({ input: process.stdin }).on("line", (line) => {
  process.stdout.write(JSON.stringify({ echo: line }) + "\\n");
});
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "maia-claude-")));
  driverPath = join(directory, "claude-driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

type Script = {
  readonly args?: readonly string[];
  readonly beforeResult?: readonly SDKMessage[];
  readonly failed?: boolean;
  readonly subscriptionType?: string;
};

/** SDK messages use snake_case fields, so these fixtures come from entries. */
const sdkMessage = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries) as unknown as SDKMessage;

const result = (text: string, failed: boolean) =>
  sdkMessage([
    ["is_error", failed],
    ["result", text],
    ["subtype", failed ? "error_during_execution" : "success"],
    ["total_cost_usd", 0.01],
    ["type", "result"],
  ]);

const rejectedWindow = sdkMessage([
  ["rate_limit_info", { resetsAt: 1_791_046_697, status: "rejected" }],
  ["type", "rate_limit_event"],
]);

/**
 * An async iterator of SDK messages built without loop statements. Like the
 * SDK's async generator, `return()` waits for the `next()` in flight.
 */
const scriptedMessages = (
  prompt: AsyncIterable<SDKUserMessage>,
  reply: (text: string) => Promise<readonly SDKMessage[]>,
) => {
  const prompts = prompt[Symbol.asyncIterator]();
  const queued: SDKMessage[] = [];
  const pull = async (): Promise<IteratorResult<SDKMessage, undefined>> => {
    const message = queued.shift();
    if (message !== undefined) return { done: false, value: message };
    const turn = await prompts.next();
    if (turn.done === true) return { done: true, value: undefined };
    queued.push(...(await reply(String(turn.value.message.content))));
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

const echoReply =
  (spawned: SpawnedProcess, script: Script) => async (text: string) => {
    const lines = createInterface({ input: spawned.stdout });
    const echoed = new Promise<string>((resolve) => {
      lines.once("line", resolve);
    });
    spawned.stdin.write(`${text}\n`);
    const { echo } = JSON.parse(await echoed) as { readonly echo: string };
    lines.close();
    return [
      ...(script.beforeResult ?? []),
      result(`echo: ${echo}`, script.failed === true),
    ];
  };

/**
 * Behaves like the Agent SDK: asks for its process synchronously, then turns
 * each prompt into one stdin line and settles it from the echoed stdout line.
 */
const scriptedQuery =
  (script: Script, log: string): ClaudeQueryFunction =>
  ({ options, prompt }) => {
    const spawn = options.spawnClaudeCodeProcess;
    if (spawn === undefined) throw new Error("Maia must supply the spawner.");
    const spawned = spawn({
      args: [driverPath, log, ...(script.args ?? ["--strict-mcp-config"])],
      command: options.pathToClaudeCodeExecutable ?? "",
      cwd: options.cwd,
      env: Object.fromEntries([
        ...Object.entries(options.env ?? {}),
        ["ANTHROPIC_API_KEY", "must-not-reach-claude"],
        ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
      ]),
      signal: new AbortController().signal,
    });
    return Object.assign(scriptedMessages(prompt, echoReply(spawned, script)), {
      close: () => spawned.kill("SIGTERM"),
      initializationResult: () =>
        Promise.resolve({
          account:
            script.subscriptionType === undefined
              ? {}
              : { subscriptionType: script.subscriptionType },
        }),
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

const noQueuedTurns: Turn[] = [];

const activation = (
  root: string,
  request?: ExecutorSessionActivationInput["request"],
): ExecutorSessionActivationInput => ({
  activationAttemptId: "launching:attempt",
  commandId: "command_claude_session",
  executor: { connectionId: "connection_claude", kind: "claude-code" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: request ?? { kind: "start" },
  sessionId: "session_claude",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: directory,
  workspaceId: "workspace_claude",
});

const setup = async (script: Script) => {
  const root = await mkdtemp(join(directory, "session-"));
  const log = join(root, "launch.json");
  const limits: { connectionId: string; limitedUntil: string }[] = [];
  const dependencies: ClaudeExecutorDependencies = {
    environment: Object.fromEntries([
      ["ANTHROPIC_API_KEY", "ambient-key"],
      ["HOME", "/home/maia"],
      ["PATH", process.env.PATH ?? ""],
    ]),
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    query: scriptedQuery(script, log),
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: (input) =>
      Effect.sync(() => {
        limits.push({ ...input });
      }),
    resolveExecutable: () => Effect.succeed({ executable: process.execPath }),
  };
  return { dependencies, limits, log, root };
};

type Conversation = Effect.Success<ReturnType<typeof openClaudeConversation>>;

const run = <TValue>(input: {
  readonly request?: ExecutorSessionActivationInput["request"];
  readonly script: Script;
  readonly use: (
    conversation: Conversation,
  ) => Effect.Effect<TValue, NodeRuntimeError>;
}) =>
  setup(input.script).then(async (context) => ({
    ...context,
    value: await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root, input.request),
          dependencies: context.dependencies,
        }).pipe(Effect.flatMap(input.use)),
      ),
    ),
  }));

const settle = (conversation: Conversation, message: string) =>
  conversation
    .prompt({ message, requestId: "claude.turn.1" })
    .pipe(Effect.flatMap((prompted) => Effect.result(prompted.settled)));

describe("Claude Code Session conversation", () => {
  it("launches Claude through the manager and settles a turn through the bridge", async () => {
    const { log, root, value } = await run({
      script: { subscriptionType: "Claude Max" },
      use: (conversation) =>
        settle(conversation, "read the README").pipe(
          Effect.flatMap((settled) =>
            (conversation.observe ?? Effect.die("unobservable")).pipe(
              Effect.map((observed) => ({ conversation, observed, settled })),
            ),
          ),
        ),
    });
    expect(value.settled).toMatchObject({
      success: { responseText: "echo: read the README" },
    });
    expect(value.conversation.binding.runtimeThreadId).toMatch(
      /^[\da-f-]{36}$/u,
    );
    expect(value.observed.activity.lastEventKind).toBe("result:success");
    const launch = JSON.parse(await readFile(log, "utf8")) as {
      readonly env: Record<string, string>;
    };
    expect(launch.env).toMatchObject(
      Object.fromEntries([
        ["CLAUDE_AGENT_SDK_CLIENT_APP", "maia/0.0.0"],
        ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
        ["CLAUDE_CONFIG_DIR", join(root, "account")],
        ["DISABLE_AUTOUPDATER", "1"],
        ["HOME", "/home/maia"],
        [
          "TMPDIR",
          join(root, "state", "harness", "claude", "session_claude", "tmp"),
        ],
      ]),
    );
    expect(Object.keys(launch.env)).not.toContain("ANTHROPIC_API_KEY");
  });

  it("announces the Session's leased ports as MAIA_PORTS and leaves PORT alone", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root),
          dependencies: {
            ...context.dependencies,
            environment: Object.fromEntries([
              ...Object.entries(context.dependencies.environment),
              ["PORT", "3000"],
            ]),
            leasedPorts: (sessionId) =>
              Effect.succeed(sessionId === "session_claude" ? [41_003] : []),
          },
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    const launch = JSON.parse(await readFile(context.log, "utf8")) as {
      readonly env: Record<string, string>;
    };
    expect(launch.env).toMatchObject(
      Object.fromEntries([["MAIA_PORTS", "41003"]]),
    );
    expect(Object.keys(launch.env)).not.toContain("PORT");
  });

  it("closes an idle Session whose message stream is still waiting", async () => {
    const { value } = await run({
      script: { subscriptionType: "Claude Max" },
      use: (conversation) =>
        Effect.sleep("100 millis").pipe(Effect.as(conversation.binding)),
    });
    expect(value.runtimeThreadId).toMatch(/^[\da-f-]{36}$/u);
  }, 5000);

  it("resumes the recorded Claude session id after a restart", async () => {
    const recorded = "5f0c7a52-6d2b-4d5e-9f0e-0c3f1d6f2a11";
    const { value } = await run({
      request: {
        kind: "resume",
        runtimeSessionId: recorded,
        runtimeThreadId: recorded,
      },
      script: { subscriptionType: "Claude Pro" },
      use: (conversation) => Effect.succeed(conversation.binding),
    });
    expect(value.runtimeThreadId).toBe(recorded);
  });

  it("fails closed without a subscription login or with a flag outside the profile", async () => {
    await expect(
      run({ script: {}, use: () => Effect.void }),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    await expect(
      run({
        script: {
          args: ["--dangerously-skip-permissions"],
          subscriptionType: "Claude Max",
        },
        use: () => Effect.void,
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("records a rejected subscription window and fails the turn as saturated", async () => {
    const { limits, value } = await run({
      script: {
        beforeResult: [rejectedWindow],
        failed: true,
        subscriptionType: "Claude Max",
      },
      use: (conversation) => settle(conversation, "work"),
    });
    expect(value).toMatchObject({ failure: { code: "saturated" } });
    expect(limits).toEqual([
      {
        connectionId: "connection_claude",
        limitedUntil: new Date(1_791_046_697 * 1000).toISOString(),
      },
    ]);
  });
});
