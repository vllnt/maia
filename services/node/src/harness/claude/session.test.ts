import { realpathSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import type {
  Query,
  SDKMessage,
  SDKUserMessage,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection, SessionStreamRecord, Turn } from "@maiaos/protocol";
import { Effect, FileSystem, Redacted, Semaphore } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { LaunchDirectory } from "../../runtime/start-directory/index.js";
import { gatewayKeyRef } from "../../secret-store/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
} from "../../session/stream/index.js";
import { makeSessionTestDatabase } from "../../testing/database.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../../testing/fake-gateway.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import { sessionStreamOrderingViolations } from "../../testing/session-stream-ordering.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type {
  ActivationPreparation,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";
import { WORKER_MCP_SERVER, WORKER_MCP_TOOLS } from "../worker-mcp/index.js";

import {
  type ClaudeExecutorDependencies,
  type ClaudeQueryFunction,
  openClaudeConversation,
  unsafeLinkIn,
} from "./session.js";
import {
  claudeSessionLaunchRequest,
  requireExpectedClaudeSpawn,
} from "./session-launch.js";
import { loadClaudeRecording } from "./testing/agent-sdk.js";
import {
  DRIVER_SOURCE,
  GATEWAY_DRIVER_SOURCE,
  SANDBOX_DRIVER_SOURCE,
  UNRECOGNISED_DRIVER_SOURCE,
} from "./testing/driver-sources.js";
import { ClaudeTurns } from "./turns.js";

let mcpBinDirectory = "";
let directory = "";
let driverPath = "";
let gatewayDriverPath = "";
let sandboxDriverPath = "";
let unrecognisedDriverPath = "";

beforeAll(async () => {
  mcpBinDirectory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-mcp-bin-")),
  );
  await symlink(
    fileURLToPath(
      new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
    ),
    join(mcpBinDirectory, "maia"),
  );
  directory = await realpath(await mkdtemp(join(tmpdir(), "maia-claude-")));
  driverPath = join(directory, "claude-driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
  gatewayDriverPath = join(directory, "claude-gateway-driver.mjs");
  await writeFile(gatewayDriverPath, GATEWAY_DRIVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
  sandboxDriverPath = join(directory, "claude-sandbox-driver.mjs");
  await writeFile(sandboxDriverPath, SANDBOX_DRIVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
  unrecognisedDriverPath = join(directory, "claude-unrecognised-driver.mjs");
  await writeFile(unrecognisedDriverPath, UNRECOGNISED_DRIVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
});

afterAll(async () => {
  await rm(mcpBinDirectory, { force: true, recursive: true });
  await rm(directory, { force: true, recursive: true });
});

type Script = {
  readonly args?: readonly string[];
  readonly beforeResult?: readonly SDKMessage[];
  /** The stand-in to launch; the echo driver by default. */
  readonly driver?: string;
  /** Like the Agent SDK, reject initialization once the process exits. */
  readonly exitsAtStart?: boolean;
  readonly failed?: boolean;
  readonly subscriptionType?: string;
};

/**
 * The Agent SDK's initialization for a custom spawner: it rejects when the
 * process exits first, tagged with the SDK's fixed error class.
 */
const initialization = (spawned: SpawnedProcess, script: Script) => {
  const answered = Promise.resolve({
    account:
      script.subscriptionType === undefined
        ? {}
        : { subscriptionType: script.subscriptionType },
  });
  if (script.exitsAtStart !== true) return answered;
  const rejected = new Promise<never>((_, reject) => {
    spawned.once("exit", (code) => {
      reject(
        Object.assign(
          new Error(`Claude Code process exited with code ${String(code)}`),
          { errorClass: "process_exited_nonzero", exitCode: code },
        ),
      );
    });
  });
  rejected.catch(() => {
    /* The Session reads the rejection; this copy keeps Node quiet. */
  });
  return rejected;
};

/** SDK messages use snake_case fields, so these fixtures come from entries. */
const sdkMessage = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries) as unknown as SDKMessage;

const result = (text: string, failed: boolean) =>
  sdkMessage([
    ["is_error", failed],
    ["num_turns", 2],
    ["result", text],
    ["subtype", failed ? "error_during_execution" : "success"],
    ["total_cost_usd", 0.01],
    ["type", "result"],
    [
      "usage",
      Object.fromEntries([
        ["cache_creation_input_tokens", 0],
        ["cache_read_input_tokens", 4],
        ["input_tokens", 10],
        ["output_tokens", 3],
      ]),
    ],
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
  (script: Script): ClaudeQueryFunction =>
  ({ options, prompt }) => {
    const spawn = options.spawnClaudeCodeProcess;
    if (spawn === undefined) throw new Error("Maia must supply the spawner.");
    const spawned = spawn({
      args: [
        ...(script.args ?? ["--strict-mcp-config"]),
        ...(Object.keys(options.mcpServers ?? {}).length === 0
          ? []
          : [
              "--mcp-config",
              JSON.stringify({ mcpServers: options.mcpServers }),
            ]),
        ...(options.plugins ?? []).flatMap((plugin) => [
          plugin.skipMcpDiscovery === true
            ? "--plugin-dir-no-mcp"
            : "--plugin-dir",
          plugin.path,
        ]),
        // The settings flags, as the Agent SDK writes them.
        ...(options.sandbox === undefined
          ? []
          : ["--settings", JSON.stringify({ sandbox: options.sandbox })]),
        `--setting-sources=${(options.settingSources ?? []).join(",")}`,
        ...(options.permissionMode === undefined
          ? []
          : ["--permission-mode", options.permissionMode]),
        // The Agent SDK adds the stdio permission tool when a callback exists.
        ...(options.canUseTool === undefined
          ? []
          : ["--permission-prompt-tool", "stdio"]),
        ...(options.resume === undefined ? [] : [`--resume=${options.resume}`]),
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
    const initialized = initialization(spawned, script);
    return Object.assign(scriptedMessages(prompt, echoReply(spawned, script)), {
      close: () => spawned.kill("SIGTERM"),
      initializationResult: () => initialized,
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
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_claude_session",
  executor: { connectionId: "connection_claude", kind: "claude-code" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: request ?? { kind: "start" },
  runtimeDirectory: join(root, "0".repeat(16)),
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

/** A `packages` folder under the root, with its identity moved by `skew` to model a swap. */
const packagesDirectory = async (
  root: string,
  skew: number,
): Promise<LaunchDirectory> => {
  const path = join(root, "packages");
  await mkdir(path, { recursive: true });
  const info = await stat(path);
  return { dev: info.dev, ino: info.ino + skew, path: await realpath(path) };
};

/** The Session's temporary folder for the fixture's runtime directory. */
const expectedTemporary = (root: string): string =>
  join(root, "ct", "0".repeat(16), "a96cbb90b1c4");

const settleOnce = (
  context: Awaited<ReturnType<typeof setup>>,
  launch: Partial<ExecutorSessionActivationInput> = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      openClaudeConversation({
        activation: {
          ...activation(context.root),
          access: "write",
          ...launch,
        },
        dependencies: context.dependencies,
      }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
    ),
  );
const launchedTemporary = async (
  context: Awaited<ReturnType<typeof setup>>,
): Promise<string | undefined> => {
  const launch = JSON.parse(await readFile(context.log, "utf8")) as {
    readonly env: Record<string, string>;
  };
  return launch.env.TMPDIR;
};

const setup = async (script: Script) => {
  const root = await mkdtemp(join(directory, "session-"));
  const log = join(root, "launch.json");
  // The approved executable: it runs the stand-in with its log, so the
  // command line holds the SDK's flags alone, as a real launch does.
  const claude = join(root, "claude");
  await writeFile(
    claude,
    `#!/bin/sh\nunset PWD\nexec '${process.execPath}' '${script.driver ?? driverPath}' '${log}' "$@"\n`,
    { encoding: "utf8", mode: 0o700 },
  );
  const limits: { connectionId: string; limitedUntil: string }[] = [];
  const dependencies: ClaudeExecutorDependencies = {
    environment: Object.fromEntries([
      ["ANTHROPIC_API_KEY", "ambient-key"],
      ["HOME", "/home/maia"],
      ["PATH", `${mcpBinDirectory}:/usr/bin:/bin`],
    ]),
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    query: scriptedQuery(script),
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: (input) =>
      Effect.sync(() => {
        limits.push({ ...input });
      }),
    resolveExecutable: () => Effect.succeed({ executable: claude }),
    sessionCredential: () =>
      Effect.succeed({
        ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
        ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
      }),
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

/** The error a Session start fails with when the stand-in exits at once. */
const startFailure = (driver: string) =>
  run({
    script: { args: [], driver, exitsAtStart: true },
    use: () => Effect.void,
  }).then(
    (): NodeRuntimeError | undefined => undefined,
    (error: unknown) => error as NodeRuntimeError,
  );

const settle = (conversation: Conversation, message: string) =>
  conversation
    .prompt({ message, requestId: "claude.turn.1", turnId: "turn_1" })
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
      success: {
        responseText: "echo: read the README",
        tokenUsage: {
          cachedInputTokens: 4,
          inputTokens: 14,
          modelCallCount: 2,
          outputTokens: 3,
          reasoningOutputTokens: 0,
          totalTokens: 17,
        },
      },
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
        ["TMPDIR", expectedTemporary(root)],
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

  it("hands the launch the Session's own credential in its environment, never in argv", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const credential = "k".repeat(43);
    await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(context.root),
          dependencies: {
            ...context.dependencies,
            sessionCredential: (sessionId) =>
              Effect.succeed(
                sessionId === "session_claude"
                  ? Object.fromEntries([
                      ["MAIA_NODE_ORIGIN", "http://127.0.0.1:41999"],
                      ["MAIA_SESSION_CREDENTIAL", credential],
                    ])
                  : {},
              ),
          },
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    const launch = JSON.parse(await readFile(context.log, "utf8")) as {
      readonly argv: readonly string[];
      readonly env: Record<string, string>;
    };
    expect(launch.env).toMatchObject(
      Object.fromEntries([
        ["MAIA_NODE_ORIGIN", "http://127.0.0.1:41999"],
        ["MAIA_SESSION_CREDENTIAL", credential],
      ]),
    );
    expect(launch.argv.join(" ")).not.toContain(credential);
    expect(
      Object.keys(launch.env)
        .filter((key) => key.startsWith("MAIA_"))
        .sort(),
    ).toEqual(["MAIA_NODE_ORIGIN", "MAIA_SESSION_CREDENTIAL"]);
  });

  it("asks the process host to deny the Session tree reads of the runtime directory and auth file", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
    const request = claudeSessionLaunchRequest({
      activation: activation(context.root),
      environment: {},
      readDenials,
      spawn: {
        args: [],
        command: "/usr/bin/claude",
        env: {},
        signal: new AbortController().signal,
      },
    });
    expect(request.readDenials).toEqual(readDenials);
    expect(request.filesystem).toBeUndefined();
    expect(request.owner.kind).toBe("claude-code-session");
    // A coding Session's tree asks for Claude's own sandbox, which holds the denials.
    const coding = claudeSessionLaunchRequest({
      activation: { ...activation(context.root), access: "write" },
      environment: {},
      readDenials,
      spawn: {
        args: [],
        command: "/usr/bin/claude",
        env: {},
        signal: new AbortController().signal,
      },
    });
    expect(coding.filesystem).toBe("vendor-sandbox");
    expect(coding.readDenials).toBeUndefined();
  });

  it("hands a coding worker's read denials, where they lie, to Claude's sandbox, its rules and Maia's guard", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const runtime = join(context.root, "runtime");
    const linked = join(context.root, "linked-runtime");
    await mkdir(runtime);
    await symlink(runtime, linked);
    // The auth file need not exist yet; Maia denies it where it would lie.
    const home = join(context.root, "home");
    await mkdir(home);
    await symlink(home, join(context.root, "linked-home"));
    const auth = join(context.root, "linked-home", "auth.json");
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const options = (access: ExecutorSessionActivationInput["access"]) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
              readDenials: [linked, auth],
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const reading = await options("read");
    expect(reading?.disallowedTools).toBeUndefined();
    const coding = await options("write");
    const located = [
      linked,
      await realpath(runtime),
      auth,
      join(await realpath(home), "auth.json"),
    ];
    expect(coding?.sandbox?.filesystem?.denyRead).toEqual(
      expect.arrayContaining(located),
    );
    // Claude's rules name an absolute path with two leading slashes.
    expect(coding?.disallowedTools).toEqual([
      ...located.flatMap((path) => [
        `Read(//${path.slice(1)})`,
        `Read(//${path.slice(1)}/**)`,
      ]),
      "Edit(//sys/**)",
    ]);
    const guard = coding?.hooks?.PreToolUse?.[0]?.hooks[0];
    const decision = await guard?.(
      Object.fromEntries([
        ["cwd", directory],
        ["hook_event_name", "PreToolUse"],
        ["session_id", "s"],
        [
          "tool_input",
          Object.fromEntries([["file_path", join(runtime, "auth.token")]]),
        ],
        ["tool_name", "Read"],
        ["tool_use_id", "t"],
        ["transcript_path", ""],
      ]) as Parameters<NonNullable<typeof guard>>[0],
      undefined,
      { signal: new AbortController().signal },
    );
    expect(JSON.stringify(decision)).toContain(
      "The path belongs to the Maia Node; no Session reads it.",
    );
  });

  it("passes the Session's effort and Agent instruction to Claude Code exactly, and refuses an effort it lacks", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (
      chosen: { effort?: "max" | "ultra"; instruction?: string } = {},
    ) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              executor: {
                connectionId: "connection_claude",
                kind: "claude-code",
                ...chosen,
              },
            },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      );
    await open({ effort: "max", instruction: "Report only defects." });
    expect(seen.at(-1)).toMatchObject({
      effort: "max",
      systemPrompt: "Report only defects.",
    });
    await open();
    expect(seen.at(-1)?.effort).toBeUndefined();
    expect(seen.at(-1)?.systemPrompt).toBeUndefined();
    const before = seen.length;
    await expect(open({ effort: "ultra" })).rejects.toMatchObject({
      message: expect.stringContaining("effort"),
    });
    expect(seen).toHaveLength(before);
  });

  it("starts and resumes Claude in the Session's start directory and keeps the sandbox on the root", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const dependencies = {
      ...context.dependencies,
      query: (request: Parameters<ClaudeQueryFunction>[0]) => {
        seen.push(request.options);
        return query(request);
      },
    };
    const open = async (
      launch: Partial<ExecutorSessionActivationInput>,
      skew: number,
    ) => {
      const startDirectory = await packagesDirectory(context.root, skew);
      return Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              ...launch,
              startDirectory,
            },
            dependencies,
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => ({ options: seen.at(-1), startDirectory }));
    };
    const started = await open({}, 0);
    expect(started.options?.cwd).toBe(started.startDirectory.path);
    const rooted = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: { ...activation(context.root), access: "write" },
          dependencies,
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    ).then(() => seen.at(-1));
    expect(started.options?.sandbox).toEqual(rooted?.sandbox);
    const resumed = await open(
      {
        request: {
          kind: "resume",
          runtimeSessionId: "11111111-1111-4111-8111-111111111111",
          runtimeThreadId: "11111111-1111-4111-8111-111111111111",
        },
      },
      0,
    );
    expect(resumed.options?.cwd).toBe(resumed.startDirectory.path);
  });

  it("fails closed before it spawns Claude when the start directory changed", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const startDirectory = await packagesDirectory(context.root, 1);
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), startDirectory },
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "path_invalid" });
  });

  it("gives a coding worker the editors and a sandboxed Bash confined to its worktree", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const options = (access: ExecutorSessionActivationInput["access"]) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const reading = await options("read");
    expect(reading?.tools).toEqual(["Glob", "Grep", "Read"]);
    expect(reading?.sandbox).toBeUndefined();
    const coding = await options("write");
    expect(coding?.tools).toEqual([
      "Glob",
      "Grep",
      "Read",
      "Bash",
      "Edit",
      "NotebookEdit",
      "Write",
    ]);
    expect(coding?.allowedTools).toEqual([
      ...(coding?.tools as string[]),
      ...WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
    ]);
    expect(coding?.mcpServers).toEqual({
      [WORKER_MCP_SERVER]: {
        args: [
          "-c",
          'cd / && PATH="$1" && export PATH && shift && exec "$@"',
          "maia-worker-mcp",
          [
            mcpBinDirectory,
            await realpath("/usr/bin"),
            await realpath("/bin"),
          ].join(":"),
          fileURLToPath(
            new URL(
              "../../../../../apps/cli/dist/bin/maia.mjs",
              import.meta.url,
            ),
          ),
          "mcp",
          "--worker",
        ],
        command: "/bin/sh",
      },
    });
    const temporary = expectedTemporary(context.root);
    expect(coding?.sandbox).toEqual({
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      credentials: {
        envVars: [{ mode: "deny", name: "ANTHROPIC_AUTH_TOKEN" }],
      },
      enabled: true,
      failIfUnavailable: true,
      filesystem: {
        allowRead: [directory, temporary],
        allowWrite: [directory, temporary],
        denyRead: [
          "/home/maia",
          "/Users",
          "/home",
          "/root",
          "/Volumes",
          "/mnt",
          "/media",
          join(context.root, "state"),
          join(context.root, "ct"),
          dirname(directory),
          dirname(dirname(directory)),
        ],
      },
      network: { allowedDomains: [] },
    });
    expect(coding?.settingSources).toEqual([]);
    expect(coding?.permissionMode).toBe("dontAsk");
  });

  it("hands a coding worker Maia's worker Skill as a launch plugin and the Skill tool", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (preparation?: ActivationPreparation, script?: Script) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access: "write" },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return (script === undefined ? query : scriptedQuery(script))(
                  request,
                );
              },
            },
            ...(preparation === undefined ? {} : { preparation }),
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const injected: ActivationPreparation = {
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    };
    const plugin = join(
      context.root,
      "state",
      "harness",
      "claude",
      "worker-skills",
      MAIA_WORKER_SKILL.digest.slice(0, 32),
    );
    const options = await open(injected);
    expect(options?.plugins).toEqual([
      { path: plugin, skipMcpDiscovery: true, type: "local" },
    ]);
    expect(options?.skills).toEqual(["maia:maia-worker"]);
    expect(options?.tools).toContain("Skill");
    expect(options?.allowedTools).toEqual([
      ...(options?.tools as string[]),
      ...WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
    ]);
    expect(options?.settingSources).toEqual([]);
    expect(
      await readFile(join(plugin, "skills/maia-worker/SKILL.md"), "utf8"),
    ).toBe(MAIA_WORKER_SKILL.markdown);
    expect(
      JSON.parse(
        await readFile(join(plugin, ".claude-plugin/plugin.json"), "utf8"),
      ),
    ).toMatchObject({ name: "maia" });
    await expect(readdir(join(context.root, "account"))).resolves.toEqual([]);

    const asking = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: { ...activation(context.root), access: "write" },
          dependencies: {
            ...context.dependencies,
            approvals: {
              ask: () => Effect.succeed({ decision: "deny", reason: "no" }),
            },
            query: (request) => {
              seen.push(request.options);
              return query(request);
            },
          },
          preparation: injected,
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    ).then(() => seen.at(-1));
    expect(asking?.tools).toEqual(
      expect.arrayContaining(["AskUserQuestion", "Skill"]),
    );
    expect(asking?.plugins).toEqual(options?.plugins);

    const plain = await open();
    expect(plain?.plugins).toBeUndefined();
    expect(plain?.skills).toBeUndefined();
    expect(plain?.tools).not.toContain("Skill");
    const stale = await open({
      skills: [{ digest: "0".repeat(64), name: "maia-worker" }],
    });
    expect(stale?.plugins).toBeUndefined();

    await expect(
      open(injected, {
        args: ["--plugin-dir", plugin],
        subscriptionType: "Claude Max",
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    await expect(
      open(injected, {
        args: ["--plugin-dir-no-mcp", join(context.root, "elsewhere")],
        subscriptionType: "Claude Max",
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("gives a read-only orchestrator the worker MCP and Skill, and a read-only worker neither", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (
      role: "orchestrator" | "worker",
      preparation: ActivationPreparation,
    ) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), role },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
            preparation,
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1));
    const injected: ActivationPreparation = {
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
    };
    const decide = async (
      options: (typeof seen)[number] | undefined,
      tool: string,
    ) => {
      const guard = options?.hooks?.PreToolUse?.[0]?.hooks[0];
      return JSON.stringify(
        await guard?.(
          Object.fromEntries([
            ["cwd", directory],
            ["hook_event_name", "PreToolUse"],
            ["session_id", "s"],
            ["tool_input", {}],
            ["tool_name", tool],
            ["tool_use_id", "t"],
            ["transcript_path", ""],
          ]) as Parameters<NonNullable<typeof guard>>[0],
          undefined,
          { signal: new AbortController().signal },
        ),
      );
    };
    const mcpTool = `mcp__${WORKER_MCP_SERVER}__context_show`;

    const orchestrator = await open("orchestrator", injected);
    expect(orchestrator?.tools).toEqual(["Glob", "Grep", "Read", "Skill"]);
    expect(orchestrator?.allowedTools).toEqual([
      ...(orchestrator?.tools as string[]),
      ...WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
    ]);
    expect(Object.keys(orchestrator?.mcpServers ?? {})).toEqual([
      WORKER_MCP_SERVER,
    ]);
    expect(orchestrator?.skills).toEqual(["maia:maia-worker"]);
    expect(orchestrator?.sandbox).toBeUndefined();
    expect(await decide(orchestrator, mcpTool)).toBe(
      JSON.stringify({ continue: true }),
    );
    expect(await decide(orchestrator, "Write")).toContain('"deny"');

    const worker = await open("worker", { skills: [] });
    expect(worker?.tools).toEqual(["Glob", "Grep", "Read"]);
    expect(worker?.allowedTools).toEqual(["Glob", "Grep", "Read"]);
    expect(worker?.mcpServers).toEqual({});
    expect(worker?.plugins).toBeUndefined();
    expect(await decide(worker, mcpTool)).toContain('"deny"');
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

  it("says why Claude did not initialize: its exit, the SDK's class and a known cause, never its text", async () => {
    const sandbox = await startFailure(sandboxDriverPath);
    expect(sandbox).toMatchObject({
      code: "configuration_invalid",
      message:
        "Claude Code did not finish its initialization (exit code 1; Agent SDK process_exited_nonzero): its Bash sandbox cannot start on this host because bubblewrap (bwrap) and socat are not installed. Install them, for example with 'apt install bubblewrap socat'.",
    });
    expect(Buffer.byteLength(sandbox?.message ?? "")).toBeLessThanOrEqual(256);
    const unrecognised = await startFailure(unrecognisedDriverPath);
    expect(unrecognised).toMatchObject({
      code: "transport_failed",
      message:
        "Claude Code did not finish its initialization (exit code 3; Agent SDK process_exited_nonzero). Maia keeps no copy of its 54 bytes of error output; run 'maia doctor'.",
    });
    expect(unrecognised?.message).not.toContain("sk-ant");
  });

  it("keeps a coding Session's sandbox sockets within a Unix socket path, and refuses a runtime folder too long for them", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const open = (runtimeDirectory: string) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              runtimeDirectory,
            },
            dependencies: { ...context.dependencies, platform: "linux" },
          }),
        ),
      );
    await expect(
      open(join(context.root, "s".repeat(80), "maia", "0".repeat(16))),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining("107-byte"),
    });
  });

  describe("the Session's temporary folder", () => {
    const recorded = "5f0c7a52-6d2b-4d5e-9f0e-0c3f1d6f2a11";
    it("is recreated private when a stopped Session is continued after it was removed", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const temporary = expectedTemporary(context.root);
      await settleOnce(context);
      await rm(temporary, { recursive: true });
      await settleOnce(context, {
        request: {
          kind: "resume",
          runtimeSessionId: recorded,
          runtimeThreadId: recorded,
        },
      });
      const resumed = await stat(temporary);
      expect(resumed.mode & 0o777).toBe(0o700);
      expect(await launchedTemporary(context)).toBe(temporary);
    });

    it("is used instead of the old folder under the state directory, which stays untouched", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const old = join(context.root, "state", "ct", "a96cbb90b1c4");
      await mkdir(old, { recursive: true });
      await writeFile(join(old, "left-over"), "x", "utf8");
      await settleOnce(context);
      expect(await launchedTemporary(context)).toBe(
        expectedTemporary(context.root),
      );
      expect(await readdir(old)).toEqual(["left-over"]);
    });

    it("tightens a folder left with loose permissions", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const temporary = expectedTemporary(context.root);
      await mkdir(temporary, { mode: 0o755, recursive: true });
      await chmod(temporary, 0o755);
      await settleOnce(context);
      const tightened = await stat(temporary);
      expect(tightened.mode & 0o777).toBe(0o700);
    });

    it("refuses a folder that is a link", async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const temporary = expectedTemporary(context.root);
      const elsewhere = join(context.root, "elsewhere");
      await mkdir(elsewhere);
      await mkdir(dirname(temporary), { recursive: true });
      await symlink(elsewhere, temporary);
      await expect(settleOnce(context)).rejects.toMatchObject({
        code: "storage_failed",
      });
      expect(await readdir(elsewhere)).toEqual([]);
    });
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

const GATEWAY_KEY = "gw_claude_key_0123456789";

/** Every file under a root that holds the text, as paths relative to it. */
const filesContaining = async (root: string, text: string) => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  const contents = await Promise.all(
    files.map(async (entry) => ({
      path: join(entry.parentPath, entry.name).slice(root.length + 1),
      text: await readFile(join(entry.parentPath, entry.name), "utf8"),
    })),
  );
  return contents
    .filter((file) => file.text.includes(text))
    .map((file) => file.path);
};

const gatewaySetup = async (
  fake: FakeGateway,
  state: "disabled" | "enabled",
) => {
  const context = await setup({ driver: gatewayDriverPath });
  const secrets = makeMemorySecretStore();
  await Effect.runPromise(
    secrets.put(
      gatewayKeyRef("connection_gateway"),
      Redacted.make(GATEWAY_KEY),
    ),
  );
  const record: Connection = {
    ...connection(context.root),
    connectionId: "connection_gateway",
    executor: "gateway",
    gateway: { baseUrl: fake.baseUrl },
    state,
  };
  const usage: unknown[] = [];
  const dependencies: ClaudeExecutorDependencies = {
    sessionCredential: () =>
      Effect.succeed({
        ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
        ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
      }),
    ...context.dependencies,
    readConnection: () => Effect.succeed(record),
    recordUsage: (...input) =>
      Effect.sync(() => {
        usage.push(input);
      }),
    secrets,
  };
  const gatewayActivation: ExecutorSessionActivationInput = {
    ...activation(context.root),
    executor: {
      connectionId: "connection_gateway",
      kind: "claude-code",
      model: "anthropic/claude-sonnet-4.5",
    },
  };
  return { ...context, activation: gatewayActivation, dependencies, usage };
};

const throughTurnEnd = (
  take: Effect.Effect<readonly SessionStreamRecord[], unknown>,
): Effect.Effect<SessionStreamRecord[], unknown> =>
  take.pipe(
    Effect.flatMap((records) =>
      records.some((record) => record.type === "turn.completed")
        ? Effect.succeed([...records])
        : throughTurnEnd(take).pipe(
            Effect.map((rest) => [...records, ...rest]),
          ),
    ),
  );

describe("Claude Code Session item stream", () => {
  it("streams the prompt and Claude's messages to an attached viewer", async () => {
    const recording = await loadClaudeRecording("tools");
    const context = await setup({
      beforeResult: recording.messages.filter(
        (message) => message.type !== "result",
      ),
      subscriptionType: "Claude Max",
    });
    const records = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_claude",
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_claude");
          const ingest = yield* hub.openIngest("session_claude");
          const conversation = yield* openClaudeConversation({
            activation: activation(context.root),
            dependencies: context.dependencies,
            items: ingest.items,
          });
          ingest.turnStarted("turn_claude");
          const settled = yield* settle(conversation, "read the README");
          ingest.turnCompleted(
            settled._tag === "Success" ? "completed" : "failed",
          );
          return yield* throughTurnEnd(viewer.take);
        }),
      ),
    );
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    const completed = records.flatMap((record) =>
      record.type === "item.completed" ? [record.item] : [],
    );
    expect(completed.map((item) => item.kind)).toEqual([
      "message",
      "tool_call",
      "command",
      "file_change",
      "file_change",
      "command",
      "message",
      "usage",
    ]);
    expect(completed[0]).toEqual({
      kind: "message",
      role: "user",
      text: "read the README",
    });
    expect(records.at(-1)).toMatchObject({
      status: "completed",
      type: "turn.completed",
    });
  });
});

describe("Claude Code Session with unreadable frames", () => {
  it("drops frames it cannot read and still settles the turn and its stream", async () => {
    const context = await setup({
      beforeResult: [
        sdkMessage([["type", "assistant"]]),
        sdkMessage([
          ["message", Object.fromEntries([["content", [JSON.parse("null")]]])],
          ["type", "assistant"],
        ]),
        sdkMessage([
          ["message", {}],
          ["type", "user"],
        ]),
        sdkMessage([
          ["event", Object.fromEntries([["type", "message_start"]])],
          ["type", "stream_event"],
        ]),
      ],
      subscriptionType: "Claude Max",
    });
    const records = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_claude",
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_claude");
          const ingest = yield* hub.openIngest("session_claude");
          const conversation = yield* openClaudeConversation({
            activation: activation(context.root),
            dependencies: context.dependencies,
            items: ingest.items,
          });
          ingest.turnStarted("turn_claude");
          const settled = yield* settle(conversation, "hi");
          expect(settled).toMatchObject({
            success: { responseText: "echo: hi" },
          });
          ingest.turnCompleted("completed");
          return yield* throughTurnEnd(viewer.take);
        }),
      ).pipe(Effect.timeout("10 seconds")),
    );
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    expect(
      records.flatMap((record) =>
        record.type === "item.completed" ? [record.item.kind] : [],
      ),
    ).toEqual(["message", "usage"]);
  });
});

describe("Claude Code Session on a gateway Connection", () => {
  let fake: FakeGateway | undefined;
  afterAll(async () => {
    await fake?.close();
  });

  it("sends each turn to the gateway with its bearer token and keeps the key out of argv and files", async () => {
    fake = await startFakeGateway();
    const context = await gatewaySetup(fake, "enabled");
    const settled = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: context.activation,
          dependencies: context.dependencies,
        }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
      ),
    );
    expect(settled).toMatchObject({ success: { responseText: "echo: hi" } });
    expect(
      fake.requests.map(({ authorization, method, path }) => ({
        authorization,
        method,
        path,
      })),
    ).toEqual([
      {
        authorization: `Bearer ${GATEWAY_KEY}`,
        method: "POST",
        path: "/v1/messages",
      },
    ]);
    expect(JSON.parse(fake.requests[0]?.body ?? "{}")).toMatchObject({
      model: "anthropic/claude-sonnet-4.5",
    });
    const launch = JSON.parse(await readFile(context.log, "utf8")) as {
      readonly argv: readonly string[];
      readonly env: Record<string, string>;
    };
    expect(Object.keys(launch.env).toSorted()).toEqual(
      [
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_MODEL",
        "CLAUDE_AGENT_SDK_CLIENT_APP",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CONFIG_DIR",
        "DISABLE_AUTOUPDATER",
        "HOME",
        "MAIA_NODE_ORIGIN",
        "MAIA_SESSION_CREDENTIAL",
        "PATH",
        "TMPDIR",
      ].toSorted(),
    );
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(
      join(
        context.root,
        "state",
        "harness",
        "claude",
        "session_claude",
        "config",
      ),
    );
    expect(launch.argv.join(" ")).not.toContain(GATEWAY_KEY);
    expect(await filesContaining(context.root, GATEWAY_KEY)).toEqual([]);
    expect(context.limits).toEqual([]);
    expect(context.usage).toEqual([]);
  });

  it("fails closed when the gateway Connection is disabled", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "disabled");
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: context.activation,
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(fake.requests).toHaveLength(before);
  });
});

describe("Claude coding worker guard on disk", () => {
  it("refuses a write through a link to nothing and allows a real new file", async () => {
    const worktree = await realpath(await mkdtemp(join(directory, "guard-")));
    await symlink(
      join(worktree, "..", "missing-outside"),
      join(worktree, "escape"),
    );
    await symlink("../nowhere", join(worktree, "ghost-dir"));
    const files = Effect.runSync(
      FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
    );
    const guard = new ClaudeTurns().guard({
      access: "write",
      realpath: (path) => {
        try {
          return realpathSync(path);
        } catch {
          return;
        }
      },
      unsafeLink: unsafeLinkIn(files),
      worktree,
    });
    const decide = (path: string) =>
      guard(
        Object.fromEntries([
          ["cwd", worktree],
          ["hook_event_name", "PreToolUse"],
          ["session_id", "s"],
          [
            "tool_input",
            Object.fromEntries([
              ["content", "x"],
              ["file_path", path],
            ]),
          ],
          ["tool_name", "Write"],
          ["tool_use_id", "t"],
          ["transcript_path", ""],
        ]) as Parameters<typeof guard>[0],
        undefined,
        { signal: new AbortController().signal },
      );
    await writeFile(join(directory, "shared-store.js"), "shared\n", "utf8");
    await link(join(directory, "shared-store.js"), join(worktree, "linked.js"));
    const decisions = await Promise.all(
      ["escape", "ghost-dir/new.ts", "linked.js", "src/new.ts"].map(decide),
    );
    expect(decisions.map((output) => JSON.stringify(output))).toEqual([
      expect.stringContaining('"deny"'),
      expect.stringContaining('"deny"'),
      expect.stringContaining('"deny"'),
      JSON.stringify({ continue: true }),
    ]);
  });

  it("denies the call when its link probe fails", async () => {
    const guard = new ClaudeTurns().guard({
      access: "write",
      realpath: () => void 0,
      unsafeLink: () => Effect.die(new Error("probe failed")),
      worktree: directory,
    });
    const output = await guard(
      Object.fromEntries([
        ["cwd", directory],
        ["hook_event_name", "PreToolUse"],
        ["session_id", "s"],
        ["tool_input", Object.fromEntries([["file_path", "a.ts"]])],
        ["tool_name", "Write"],
        ["tool_use_id", "t"],
        ["transcript_path", ""],
      ]) as Parameters<typeof guard>[0],
      undefined,
      { signal: new AbortController().signal },
    );
    expect(JSON.stringify(output)).toContain('"deny"');
  });
});

const SESSION_UUID = "6f1c8f0e-52e1-4b1f-9a8c-0d0f5f3f7a11";

/** The permission mode and Session id the Agent SDK writes for a new worker. */
const identity = [
  "--permission-mode",
  "dontAsk",
  `--session-id=${SESSION_UUID}`,
];

describe("Claude worker MCP boundary", () => {
  it("admits only the exact generated config and refuses changes, duplication and non-strict launches", () => {
    const workerMcp = {
      args: ["mcp", "--worker"],
      command: "/opt/maia/bin/maia",
    };
    const config = JSON.stringify({
      mcpServers: { [WORKER_MCP_SERVER]: workerMcp },
    });
    const expected = {
      access: "read" as const,
      executable: "/opt/claude",
      readDenials: [],
      session: { id: SESSION_UUID, resumed: false },
      workerMcp,
      workingDirectory: "/worktree",
    };
    const request = {
      args: [
        "--strict-mcp-config",
        "--mcp-config",
        config,
        "--setting-sources=",
        ...identity,
      ],
      command: expected.executable,
      cwd: expected.workingDirectory,
      env: { ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43) },
      signal: new AbortController().signal,
    };
    expect(requireExpectedClaudeSpawn(request, expected)).toBe(request);
    expect(request.args.join(" ")).not.toContain(
      request.env.MAIA_SESSION_CREDENTIAL,
    );
    [
      ["--mcp-config", config, "--setting-sources=", ...identity],
      [...request.args, "--mcp-config", config],
      [
        "--strict-mcp-config",
        "--mcp-config",
        config.replace("--worker", "--other"),
        "--setting-sources=",
        ...identity,
      ],
      ["--strict-mcp-config", "--setting-sources=", ...identity],
    ].forEach((arguments_) => {
      expect(
        requireExpectedClaudeSpawn({ ...request, args: arguments_ }, expected),
      ).toMatchObject({ code: "configuration_invalid" });
    });
  });

  it("refuses any flag the Agent SDK writes twice, whatever its name", () => {
    const workerMcp = {
      args: ["mcp", "--worker"],
      command: "/opt/maia/bin/maia",
    };
    const expected = {
      access: "read" as const,
      executable: "/opt/claude",
      readDenials: [],
      session: { id: SESSION_UUID, resumed: false },
      workerMcp,
      workingDirectory: "/worktree",
    };
    const base = [
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({ mcpServers: { [WORKER_MCP_SERVER]: workerMcp } }),
      "--setting-sources=",
      ...identity,
    ];
    const decide = (extra: readonly string[]) =>
      requireExpectedClaudeSpawn(
        {
          args: [...base, ...extra],
          command: expected.executable,
          cwd: expected.workingDirectory,
          env: {},
          signal: new AbortController().signal,
        },
        expected,
      );
    const flags = [
      ["--allowedTools", "Read"],
      ["--effort", "high"],
      ["--input-format", "stream-json"],
      ["--output-format", "stream-json"],
      ["--tools", "Read"],
      ["--verbose"],
    ];
    expect(flags.map((flag) => "code" in decide(flag))).toEqual(
      flags.map(() => false),
    );
    expect(flags.map((flag) => "code" in decide([...flag, ...flag]))).toEqual(
      flags.map(() => true),
    );
  });
});

/** Inline settings, as the Agent SDK passes them. */
const settings = (value: unknown) => ["--settings", JSON.stringify(value)];

describe("Claude coding worker sandbox boundary", () => {
  const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
  const sandbox = {
    allowUnsandboxedCommands: false,
    enabled: true,
    failIfUnavailable: true,
    filesystem: {
      allowWrite: ["/worktree"],
      denyRead: ["/home", ...readDenials],
    },
  };
  const expected = {
    access: "write" as const,
    executable: "/opt/claude",
    readDenials,
    sandbox,
    session: { id: SESSION_UUID, resumed: false },
    workingDirectory: "/worktree",
  };
  const rules = [
    "--disallowedTools",
    [
      ...readDenials.flatMap((path) => [`Read(/${path})`, `Read(/${path}/**)`]),
      "Edit(//sys/**)",
    ].join(","),
  ];
  const admitted = [
    ...settings({ sandbox }),
    "--setting-sources=",
    ...rules,
    ...identity,
  ];
  const request = (arguments_: readonly string[]) => ({
    args: [...arguments_],
    command: expected.executable,
    cwd: expected.workingDirectory,
    env: {},
    signal: new AbortController().signal,
  });
  const decided = (arguments_: readonly string[]) =>
    requireExpectedClaudeSpawn(request(arguments_), expected);

  it("admits Maia's exact sandbox settings, no setting sources and its denial rules", () => {
    expect(decided(admitted)).toMatchObject({ args: admitted });
    // A reading worker's tree keeps Landlock; it carries no settings or rules.
    expect(
      requireExpectedClaudeSpawn(request(["--setting-sources=", ...identity]), {
        ...expected,
        access: "read",
      }),
    ).toMatchObject({ args: ["--setting-sources=", ...identity] });
  });

  it("refuses a repeated or swapped permission mode and Session identity, new or resumed", () => {
    const other = "11111111-2222-4333-8444-555555555555";
    const resumed = {
      ...expected,
      session: { id: SESSION_UUID, resumed: true },
    };
    const refusals = [
      decided([...admitted, "--permission-mode", "bypassPermissions"]),
      decided([...admitted, "--permission-mode", "dontAsk"]),
      decided([...admitted, `--resume=${other}`]),
      decided([...admitted, `--session-id=${other}`]),
      decided(
        admitted.filter((argument) => !argument.startsWith("--session-id")),
      ),
      decided(
        admitted.map((argument) =>
          argument === "dontAsk" ? "default" : argument,
        ),
      ),
      requireExpectedClaudeSpawn(request(admitted), resumed),
      requireExpectedClaudeSpawn(
        request([
          ...admitted.filter(
            (argument) => !argument.startsWith("--session-id"),
          ),
          `--resume=${SESSION_UUID}`,
          `--session-id=${other}`,
        ]),
        resumed,
      ),
    ].map((decision) => ("code" in decision ? decision.code : "admitted"));
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
    expect(
      requireExpectedClaudeSpawn(
        request([
          ...admitted.filter(
            (argument) => !argument.startsWith("--session-id"),
          ),
          `--resume=${SESSION_UUID}`,
        ]),
        resumed,
      ),
    ).toMatchObject({ command: "/opt/claude" });
  });

  it("refuses a missing, weakened, file-based, duplicate or conflicting setting", () => {
    const disabled = JSON.stringify({ sandbox: { enabled: false } });
    const refusals = [
      rules,
      ["--settings", disabled, "--setting-sources=", ...rules],
      ...[
        { allowUnsandboxedCommands: true },
        { enabled: false },
        { failIfUnavailable: false },
        { filesystem: { denyRead: [readDenials[0]] } },
      ].map((change) => [
        ...settings({ sandbox: { ...sandbox, ...change } }),
        "--setting-sources=",
        ...rules,
      ]),
      [
        ...settings({ apiKeyHelper: "/bin/true", sandbox }),
        "--setting-sources=",
        ...rules,
      ],
      [
        "--settings",
        "/worktree/.claude/settings.json",
        "--setting-sources=",
        ...rules,
      ],
      [...admitted, ...settings({ sandbox })],
      [...admitted, `--settings=${disabled}`],
      [...admitted, "--managed-settings", disabled],
      [...settings({ sandbox }), ...rules],
      [...settings({ sandbox }), "--setting-sources=project", ...rules],
      [...admitted, "--setting-sources", "user"],
      [...settings({ sandbox }), "--setting-sources="],
      [
        ...settings({ sandbox }),
        "--setting-sources=",
        "--disallowedTools",
        "Edit(//sys/**)",
      ],
      [...admitted, "--disallowed-tools", "Bash(true)"],
    ].map((arguments_) => {
      const decision = decided(arguments_);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
    expect(decided(rules)).toMatchObject({
      message:
        "The Agent SDK changed the settings or denial rules of a Claude Code worker.",
    });
  });

  it("refuses settings that differ from Maia's anywhere, even by an added field", () => {
    const refusals = [
      { ...sandbox, filesystem: { ...sandbox.filesystem, disabled: true } },
      {
        ...sandbox,
        filesystem: { ...sandbox.filesystem, allowRead: readDenials },
      },
      { ...sandbox, network: { allowedDomains: ["*"] } },
    ].map((changed) => {
      const decision = decided([
        ...settings({ sandbox: changed }),
        "--setting-sources=",
        ...rules,
      ]);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
  });

  it("reads the command line by the Agent SDK's grammar: a flag Claude would take as a value, after `--` or unknown refuses", () => {
    const hidden = (flag: string) => {
      const at = admitted.indexOf(flag);
      return [
        ...admitted.slice(0, at),
        "--system-prompt",
        ...admitted.slice(at),
      ];
    };
    const withoutSources = admitted.filter(
      (argument) => argument !== "--setting-sources=",
    );
    const refusals = [
      hidden("--setting-sources="),
      hidden("--settings"),
      hidden("--disallowedTools"),
      // A flag Claude would take as another flag's value.
      [
        ...withoutSources.slice(0, 2),
        "--allowedTools",
        "--setting-sources=",
        ...withoutSources.slice(2),
      ],
      [...withoutSources, "--", "--setting-sources="],
      [...admitted, "--debug"],
      [...admitted, "worktree-prompt"],
      [...admitted, "-p"],
      [...admitted.slice(0, -1), "--session-id"],
    ].map((arguments_) => {
      const decision = decided(arguments_);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
  });

  it("refuses a reading launch that carries settings or drops the empty setting sources", () => {
    const reading = { ...expected, access: "read" as const };
    const refusals = [
      [],
      [...settings({ sandbox }), "--setting-sources="],
      ["--setting-sources=project"],
      ["--setting-sources=", "--setting-sources=user"],
    ].map((arguments_) => {
      const decision = requireExpectedClaudeSpawn(request(arguments_), reading);
      return "code" in decision ? decision.code : "admitted";
    });
    expect(refusals).toEqual(refusals.map(() => "configuration_invalid"));
  });

  it("refuses a coding Session whose command line turns Claude's sandbox off", async () => {
    const context = await setup({
      args: [
        "--strict-mcp-config",
        "--settings",
        JSON.stringify({ sandbox: { enabled: false } }),
      ],
      subscriptionType: "Claude Max",
    });
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: { ...activation(context.root), access: "write" },
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });
});
