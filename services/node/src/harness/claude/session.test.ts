import { realpathSync } from "node:fs";
import {
  link,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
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
import { ClaudeTurns } from "./turns.js";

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

// A stand-in that, like Claude Code, sends each turn to ANTHROPIC_BASE_URL.
const GATEWAY_DRIVER_SOURCE = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [log] = process.argv.slice(2);
const { __CF_USER_TEXT_ENCODING: _darwin, ...env } = process.env;
writeFileSync(log, JSON.stringify({ argv: process.argv.slice(3), env: { ...env, ANTHROPIC_AUTH_TOKEN: env.ANTHROPIC_AUTH_TOKEN === undefined ? undefined : "<redacted>" } }));
createInterface({ input: process.stdin }).on("line", async (line) => {
  await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
    body: JSON.stringify({ messages: [{ content: line, role: "user" }], model: process.env.ANTHROPIC_MODEL }),
    headers: { authorization: "Bearer " + process.env.ANTHROPIC_AUTH_TOKEN, "content-type": "application/json" },
    method: "POST",
  });
  process.stdout.write(JSON.stringify({ echo: line }) + "\\n");
});
`;

let mcpBinDirectory = "";
let directory = "";
let driverPath = "";
let gatewayDriverPath = "";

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
  readonly failed?: boolean;
  readonly subscriptionType?: string;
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
  (script: Script, log: string): ClaudeQueryFunction =>
  ({ options, prompt }) => {
    const spawn = options.spawnClaudeCodeProcess;
    if (spawn === undefined) throw new Error("Maia must supply the spawner.");
    const spawned = spawn({
      args: [
        script.driver ?? driverPath,
        log,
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
  access: "read",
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
      ["PATH", `${mcpBinDirectory}:/usr/bin:/bin`],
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
    expect(request.owner.kind).toBe("claude-code-session");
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
    const temporary = join(
      context.root,
      "state",
      "harness",
      "claude",
      "session_claude",
      "tmp",
    );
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
                return (
                  script === undefined
                    ? query
                    : scriptedQuery(script, context.log)
                )(request);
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
      executable: "/opt/claude",
      workerMcp,
      workingDirectory: "/worktree",
    };
    const request = {
      args: ["--strict-mcp-config", "--mcp-config", config],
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
      ["--mcp-config", config],
      [...request.args, "--mcp-config", config],
      [
        "--strict-mcp-config",
        "--mcp-config",
        config.replace("--worker", "--other"),
      ],
      ["--strict-mcp-config"],
    ].forEach((arguments_) => {
      expect(
        requireExpectedClaudeSpawn({ ...request, args: arguments_ }, expected),
      ).toMatchObject({ code: "configuration_invalid" });
    });
  });
});
