import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import type { Connection } from "@maiaos/protocol";
import { Effect, FileSystem, Option } from "effect";
import { PlatformError, SystemError } from "effect/PlatformError";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { treeBytes } from "../../testing/access/index.js";
import { workspaceWorkerCli } from "../../testing/executor-node/index.js";
import { passedVariables } from "../../testing/launcher-environment.js";
import { skillFolder, syncedSkillAt } from "../../testing/skills-sync.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type {
  ActivationPreparation,
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";
import { forbiddenGatewayProxy } from "../testing/gateway-proxy.js";

import {
  claudeCodeRegistration,
  makeClaudeExecutorRuntime,
} from "./executor-runtime.js";
import { hostWithheldReason } from "./sandbox/index.js";
import {
  type ClaudeExecutorDependencies,
  type ClaudeQueryFunction,
  openClaudeConversation,
} from "./session/index.js";
import { removeTestFolder } from "./testing/session-fixture.js";

const DRIVER_SOURCE = `
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [log] = process.argv.slice(2);
const folder = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? "", ".claude");
let userSettings;
try { userSettings = JSON.parse(readFileSync(join(folder, "settings.json"), "utf8")); } catch {}
const value = process.argv[process.argv.indexOf("--settings") + 1];
let flagSettings;
let flagSettingsMode;
if (process.argv.includes("--settings") && value !== undefined) {
  const inline = value.startsWith("{");
  flagSettings = JSON.parse(inline ? value : readFileSync(value, "utf8"));
  if (!inline) flagSettingsMode = statSync(value).mode & 0o777;
}
writeFileSync(log, JSON.stringify({ argv: process.argv.slice(3), cwd: process.cwd(), env: process.env, flagSettings, flagSettingsMode, userSettings }));
process.stdin.resume();
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-claude-host-")),
  );
  driverPath = join(directory, "claude-driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await removeTestFolder(directory);
});

/** The flags the Agent SDK writes for a host-authority Session's options. */
const hostFlags = (options: Options): readonly string[] => [
  "--output-format",
  "stream-json",
  "--verbose",
  "--input-format",
  "stream-json",
  ...(options.resume === undefined ? [] : [`--resume=${options.resume}`]),
  "--setting-sources=" + (options.settingSources ?? []).join(","),
  "--permission-mode",
  options.permissionMode ?? "default",
  ...(options.canUseTool === undefined
    ? []
    : ["--permission-prompt-tool", "stdio"]),
  ...(options.allowDangerouslySkipPermissions === true
    ? ["--allow-dangerously-skip-permissions"]
    : []),
  "--include-partial-messages",
  ...Object.entries(options.extraArgs ?? {}).flatMap(([name, value]) =>
    typeof value === "string" ? [`--${name}`, value] : [`--${name}`],
  ),
  ...(options.sessionId === undefined
    ? []
    : [`--session-id=${options.sessionId}`]),
];

/**
 * The worker profile's settings, denial and MCP flags, as the Agent SDK
 * writes them: a settings file path, or the sandbox inline, never both.
 */
const settingsValue = (options: Options): string | undefined => {
  if (typeof options.settings !== "string")
    return options.sandbox === undefined
      ? undefined
      : JSON.stringify({ sandbox: options.sandbox });
  if (options.sandbox !== undefined)
    throw new Error(
      "Cannot use both a settings file path and the sandbox option.",
    );
  return options.settings;
};

const workerFlags = (options: Options): readonly string[] => {
  const settings = settingsValue(options);
  const servers = options.mcpServers ?? {};
  return [
    ...(settings === undefined ? [] : ["--settings", settings]),
    ...((options.disallowedTools ?? []).length === 0
      ? []
      : ["--disallowedTools", (options.disallowedTools ?? []).join(",")]),
    ...(Object.keys(servers).length === 0
      ? []
      : ["--mcp-config", JSON.stringify({ mcpServers: servers })]),
    ...(options.strictMcpConfig === true ? ["--strict-mcp-config"] : []),
    ...(options.plugins ?? []).flatMap((plugin) => [
      plugin.skipMcpDiscovery === true ? "--plugin-dir-no-mcp" : "--plugin-dir",
      plugin.path,
    ]),
  ];
};

/** A Claude that launches its process, answers initialize, and never speaks. */
const quietQuery =
  (
    extraArguments: readonly string[],
    initialization: () => Promise<unknown> = () =>
      Promise.resolve({ account: { subscriptionType: "Claude Max" } }),
  ): ClaudeQueryFunction =>
  ({ options }) => {
    const spawn = options.spawnClaudeCodeProcess;
    if (spawn === undefined) throw new Error("Maia must supply the spawner.");
    const spawned = spawn({
      args: [...hostFlags(options), ...workerFlags(options), ...extraArguments],
      command: options.pathToClaudeCodeExecutable ?? "",
      cwd: options.cwd,
      env: Object.fromEntries([
        ...Object.entries(options.env ?? {}),
        ["ANTHROPIC_API_KEY", "must-not-reach-claude"],
        ["CLAUDE_CODE_ENTRYPOINT", "sdk-ts"],
      ]),
      signal: new AbortController().signal,
    });
    const iterator = {
      next: () => Promise.withResolvers<never>().promise,
      return: () => Promise.resolve({ done: true as const, value: undefined }),
      [Symbol.asyncIterator]: () => iterator,
    };
    return Object.assign(iterator, {
      close: () => spawned.kill("SIGTERM"),
      initializationResult: initialization,
      interrupt: () => Promise.resolve(),
    }) as unknown as Query;
  };

const connection = (configRoot: Connection["configRoot"]): Connection => ({
  configRoot,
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

const activation = (
  root: string,
  extra: Partial<ExecutorSessionActivationInput>,
): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_claude_host",
  executor: { connectionId: "connection_claude", kind: "claude-code" },
  hostAuthority: { permission: "acceptEdits" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" },
  runtimeDirectory: join(root, "0".repeat(16)),
  sessionId: "session_claude",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync((): undefined => undefined),
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: directory,
  workspaceId: "workspace_claude",
  ...extra,
});

/** The Node's own environment: allow-listed variables beside Maia's and unrelated ones. */
const nodeEnvironment = Object.fromEntries([
  ["ANTHROPIC_API_KEY", "ambient-key"],
  ["CLAUDE_CONFIG_DIR", "/home/user/other-claude"],
  ["GH_TOKEN", "gh-token"],
  ["HOME", "/home/user"],
  ["LC_ALL", "C.UTF-8"],
  ["MAIA_NODE_TOKEN", "operator-bearer"],
  ["MAIA_PORTS", "41003"],
  ["OPENAI_API_KEY", "openai-key"],
  ["PATH", "/usr/bin:/bin"],
  ["SSH_AUTH_SOCK", "/run/user/1000/agent"],
  ["TMPDIR", "/tmp/user"],
  ["USER", "user"],
]);

type LaunchLog = {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  /** What the one `--settings` value held, read from its file when it names one. */
  readonly flagSettings?: Record<string, unknown>;
  /** The permission bits of a `--settings` file. */
  readonly flagSettingsMode?: number;
  /** What the child found in the user's own Claude folder, as Claude resolves it. */
  readonly userSettings?: { readonly env?: Record<string, string> };
};

type HostRun = {
  readonly activation?: Partial<ExecutorSessionActivationInput>;
  readonly arguments_?: readonly string[];
  readonly configRoot?: Connection["configRoot"];
  readonly dependencies?: Partial<ClaudeExecutorDependencies>;
  /** The custom endpoint `maia setup` recorded from the CLI's own settings. */
  readonly endpoint?: NonNullable<Connection["endpoint"]>;
  /** The approved binary's digest, which lets the launch read its version. */
  readonly executableSha256?: string;
  /** What Claude answers to initialize; a Max subscription when absent. */
  readonly initialization?: () => Promise<unknown>;
  /** What the launch's preparation gave it. */
  readonly preparation?: ActivationPreparation;
  /** Launches a worker Session with this access instead of a host-authority one. */
  readonly worker?: ExecutorSessionActivationInput["access"];
};

/** The run's activation: a host-authority Session, or a worker one without host authority. */
const runActivation = (
  root: string,
  input: HostRun,
): ExecutorSessionActivationInput => {
  const host = activation(root, input.activation ?? {});
  if (input.worker === undefined) return host;
  const { hostAuthority: _host, ...worker } = host;
  return { ...worker, access: input.worker };
};

/** Opens the conversation, then reads what the child recorded at launch. */
const launchHost = async (input: HostRun = {}): Promise<LaunchLog> => {
  const root = await mkdtemp(join(directory, "session-"));
  await mkdir(join(root, "state"), { recursive: true });
  const log = join(root, "launch.json");
  const claude = join(root, "claude");
  await writeFile(
    claude,
    `#!/bin/sh\nunset PWD\nexec '${process.execPath}' '${driverPath}' '${log}' "$@"\n`,
    { encoding: "utf8", mode: 0o700 },
  );
  const dependencies: ClaudeExecutorDependencies = {
    environment: nodeEnvironment,
    gatewayProxy: forbiddenGatewayProxy,
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    query: quietQuery(input.arguments_ ?? [], input.initialization),
    readConnection: () =>
      Effect.succeed({
        ...connection(input.configRoot ?? { kind: "system-default" }),
        ...(input.endpoint === undefined ? {} : { endpoint: input.endpoint }),
      }),
    recordLimit: () => Effect.void,
    resolveExecutable: () =>
      Effect.succeed({
        executable: claude,
        ...(input.executableSha256 === undefined
          ? {}
          : { executableSha256: input.executableSha256 }),
      }),
    ...input.dependencies,
  };
  return Effect.runPromise(
    Effect.scoped(
      openClaudeConversation({
        activation: runActivation(root, input),
        dependencies,
        ...(input.preparation === undefined
          ? {}
          : { preparation: input.preparation }),
      }).pipe(
        Effect.flatMap(() =>
          Effect.promise(() =>
            vi.waitFor(async () => {
              const text = await readFile(log, "utf8");
              return JSON.parse(text) as LaunchLog;
            }),
          ),
        ),
      ),
    ),
  );
};

const refusalCode = (input: HostRun) =>
  launchHost(input).then(
    () => "launched",
    (error: unknown) => (error as NodeRuntimeError).code,
  );

/** A launch's credential file and the Node origin, as the Node's credential service names them (G1). */
const launchCredential = (sessionId: string) =>
  Effect.succeed({
    credentialFile: `/state/session-credentials/${sessionId}/credential`,
    origin: "http://127.0.0.1:41999",
  });

describe("Claude Code host-authority Session", () => {
  it("runs as the user: the allow-listed environment, the user's own Claude config, no Maia secret, and Maia's worker MCP server reading its credential file (G1)", async () => {
    const credentialCalls: string[] = [];
    const launch = await launchHost({
      dependencies: {
        environment: nodeEnvironment,
        sessionCredential: (sessionId) =>
          Effect.andThen(
            Effect.sync(() => credentialCalls.push(sessionId)),
            launchCredential(sessionId),
          ),
        workerCli: workspaceWorkerCli(),
      },
    });
    expect(passedVariables(Object.keys(launch.env))).toEqual(
      [
        "GH_TOKEN",
        "HOME",
        "LC_ALL",
        "PATH",
        "SSH_AUTH_SOCK",
        "TMPDIR",
        "USER",
      ].toSorted(),
    );
    expect(launch.env).toMatchObject(
      Object.fromEntries([
        ["GH_TOKEN", "gh-token"],
        ["HOME", "/home/user"],
        ["TMPDIR", "/tmp/user"],
      ]),
    );
    expect(JSON.stringify(launch)).not.toContain("operator-bearer");
    const config = launch.argv[launch.argv.indexOf("--mcp-config") + 1];
    expect(config).toMatch(/^\{"mcpServers":\{"maia_worker":\{/u);
    expect(config).toContain(
      `"mcp","--worker","--credential-file","/state/session-credentials/session_claude/credential","--origin","http://127.0.0.1:41999"]`,
    );
    expect(launch.argv).not.toContain("--strict-mcp-config");
    expect(credentialCalls).toEqual(["session_claude"]);
  });

  it("runs on the user's own Claude config, settings endpoint included, with no key copied into Maia", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    await mkdir(join(home, ".claude"), { recursive: true });
    const endpoint = "http://proxy.example:8317";
    const key = "sk-user-endpoint-key-0123456789";
    await writeFile(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        env: Object.fromEntries([
          ["ANTHROPIC_AUTH_TOKEN", key],
          ["ANTHROPIC_BASE_URL", endpoint],
        ]),
      }),
    );
    const launch = await launchHost({
      dependencies: {
        environment: Object.fromEntries([
          ...Object.entries(nodeEnvironment),
          ["HOME", home],
        ]),
      },
    });
    expect(launch.userSettings?.env?.ANTHROPIC_BASE_URL).toBe(endpoint);
    expect(launch.env.HOME).toBe(home);
    expect(
      Object.keys(launch.env).filter((name) =>
        /^(ANTHROPIC|CLAUDE)/u.test(name),
      ),
    ).toEqual([]);
    expect(launch.argv).toContain("--setting-sources=user,project,local");
    expect(JSON.stringify([launch.argv, launch.env])).not.toContain(key);
  });

  it("runs an account adopted from the CLI's settings with their base URL and helper in effect, never running the helper or setting a key", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    await mkdir(join(home, ".claude"), { recursive: true });
    const ran = join(home, "helper-ran");
    const helper = join(home, "print-key");
    await writeFile(helper, `#!/bin/sh\ntouch '${ran}'\necho key\n`, {
      mode: 0o700,
    });
    const endpoint = "https://proxy.example.test:8317";
    await writeFile(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        apiKeyHelper: helper,
        env: { ["ANTHROPIC_BASE_URL"]: endpoint },
      }),
    );
    const launch = await launchHost({
      dependencies: {
        environment: Object.fromEntries([
          ...Object.entries(nodeEnvironment),
          ["HOME", home],
        ]),
      },
      endpoint: { credential: "cli-config", host: "proxy.example.test:8317" },
    });
    expect(launch.userSettings).toEqual({
      apiKeyHelper: helper,
      env: { ["ANTHROPIC_BASE_URL"]: endpoint },
    });
    expect(launch.env.HOME).toBe(home);
    expect(
      Object.keys(launch.env).filter((name) =>
        /^(ANTHROPIC|CLAUDE_CONFIG|MAIA_GATEWAY)/u.test(name),
      ),
    ).toEqual([]);
    expect(launch.argv).toContain("--setting-sources=user,project,local");
    expect(
      await readFile(ran, "utf8").then(
        () => "ran",
        () => "never ran",
      ),
    ).toBe("never ran");
  });

  it("authenticates as the user configured it: no subscription metadata is not a refusal", async () => {
    const launch = await launchHost({
      initialization: () => Promise.resolve({ account: {} }),
    });
    expect(launch.argv).toContain("--setting-sources=user,project,local");
  });

  it("still fails a host Session whose Claude fails to initialize", async () => {
    expect(
      await refusalCode({
        initialization: () => Promise.reject(new Error("initialize failed")),
      }),
    ).not.toBe("launched");
  });

  it("loads the user's settings sources and passes the caller's permission mode, with no Maia profile flag", async () => {
    const { argv, cwd } = await launchHost();
    expect(cwd).toBe(directory);
    expect(argv).toContain("--setting-sources=user,project,local");
    expect(argv).toContain("--replay-user-messages");
    expect(argv.join(" ")).toContain("--permission-mode acceptEdits");
    expect(
      [
        "--settings",
        "--mcp-config",
        "--strict-mcp-config",
        "--tools",
        "--allowedTools",
        "--disallowedTools",
      ].filter((forbidden) => argv.includes(forbidden)),
    ).toEqual([]);
    expect(argv).toContain("--plugin-dir-no-mcp");
  });

  it("refuses a Maia-managed Connection: a host Session runs on the user's own Claude configuration", async () => {
    expect(
      await refusalCode({
        configRoot: { kind: "maia-managed", path: join(directory, "account") },
      }),
    ).toBe("configuration_invalid");
  });

  it("allows bypassing permissions when the caller asks, and passes the SDK default otherwise", async () => {
    const bypass = await launchHost({
      activation: { hostAuthority: { permission: "bypassPermissions" } },
    });
    expect(bypass.argv).toContain("--allow-dangerously-skip-permissions");
    expect(bypass.argv.join(" ")).toContain(
      "--permission-mode bypassPermissions",
    );
    const unspecified = await launchHost({ activation: { hostAuthority: {} } });
    expect(unspecified.argv.join(" ")).toContain("--permission-mode default");
  });

  it("resumes the recorded Claude session with the Session's persisted permission mode", async () => {
    const threadId = "11111111-2222-4333-8444-555555555555";
    const { argv } = await launchHost({
      activation: {
        hostAuthority: { permission: "plan" },
        request: {
          kind: "resume",
          runtimeSessionId: threadId,
          runtimeThreadId: threadId,
        },
      },
    });
    expect(argv).toContain(`--resume=${threadId}`);
    expect(argv.some((argument) => argument.startsWith("--session-id"))).toBe(
      false,
    );
    expect(argv.join(" ")).toContain("--permission-mode plan");
  });

  it("asks a person for a stored read-access host Session, through Maia's approval path", async () => {
    const root = await mkdtemp(join(directory, "approval-"));
    await mkdir(join(root, "state"), { recursive: true });
    const claude = join(root, "claude");
    await writeFile(
      claude,
      `#!/bin/sh\nunset PWD\nexec '${process.execPath}' '${driverPath}' '${join(root, "launch.json")}' "$@"\n`,
      { encoding: "utf8", mode: 0o700 },
    );
    const asked: string[] = [];
    let permissionPrompt: Options["canUseTool"];
    const quiet = quietQuery([]);
    const decision = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: activation(root, { access: "read" }),
          dependencies: {
            approvals: {
              ask: (request) =>
                Effect.sync(() => {
                  asked.push(request.turnId);
                  return { decision: "approve" as const, forSession: false };
                }),
            },
            environment: nodeEnvironment,
            maiaVersion: "0.0.0",
            manager: makeTestProcessResourceManager().manager,
            query: (request) => {
              permissionPrompt = request.options.canUseTool;
              return quiet(request);
            },
            readConnection: () =>
              Effect.succeed(connection({ kind: "system-default" })),
            recordLimit: () => Effect.void,
            resolveExecutable: () => Effect.succeed({ executable: claude }),
          },
        }).pipe(
          Effect.tap((conversation) =>
            conversation.prompt({
              message: "list",
              requestId: "claude.turn.1",
              turnId: "turn_1",
            }),
          ),
          Effect.flatMap(() =>
            Effect.promise(async () =>
              permissionPrompt?.(
                "Bash",
                { command: "ls" },
                {
                  requestId: "request_1",
                  signal: new AbortController().signal,
                  toolUseID: "tool_1",
                },
              ),
            ),
          ),
        ),
      ),
    );
    expect(decision).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
    });
    expect(asked).toEqual(["turn_1"]);
  });

  it("refuses a command line that adds, repeats or changes a flag, before anything starts", async () => {
    const extras = [
      ["--settings", JSON.stringify({ sandbox: { enabled: false } })],
      ["--mcp-config", "{}"],
      ["--allowedTools", "Bash"],
      ["--permission-mode", "bypassPermissions"],
      ["--setting-sources=user"],
      ["--replay-user-messages"],
      ["--unknown"],
    ];
    const outcomes = await Promise.all(
      extras.map((arguments_) => refusalCode({ arguments_ })),
    );
    expect(outcomes).toEqual(extras.map(() => "configuration_invalid"));
  });

  it("refuses a gateway Connection and a permission mode Claude Code lacks", async () => {
    const outcomes = await Promise.all([
      refusalCode({
        dependencies: {
          readConnection: () =>
            Effect.succeed({
              ...connection({ kind: "system-default" }),
              executor: "gateway" as const,
            }),
        },
      }),
      refusalCode({
        activation: { hostAuthority: { permission: "on-request" } },
      }),
    ]);
    expect(outcomes).toEqual([
      "configuration_invalid",
      "configuration_invalid",
    ]);
  });
});

/** Whether the test helper wrote its marker: Maia must never run it. */
const helperRan = (ran: string) =>
  readFile(ran, "utf8").then(
    () => "ran",
    () => "never ran",
  );

/** Settings that name `url` as the base URL beside the helper. */
const naming = (url: string) => (helper: string) =>
  JSON.stringify({
    apiKeyHelper: helper,
    env: { ["ANTHROPIC_BASE_URL"]: url },
  });
const HOST = "its settings now name another host";
const HELPER =
  "its settings no longer name a key helper and a base URL that is https, or http to a loopback host";
const FILE_FORM = "its settings file is not a regular file of at most 1 MiB";
const UNREADABLE = "Maia cannot read its settings file";
const NO_FOLDER = "the Node has no user Claude folder";

/** The refusal names its reason and neither the endpoint nor the helper. */
const expectRefused = (
  error: NodeRuntimeError,
  reason: string,
  helper: string,
) => {
  expect(error.code).toBe("configuration_invalid");
  expect(error.message).toContain(reason);
  expect(error.message).not.toContain(helper);
  expect(error.message).not.toContain("example.test");
  expect(error.message).not.toContain("198.51.100");
};

/** A Claude that changes Maia's settings file before it asks for its process. */
const changingQuery =
  (change: (path: string) => void): ClaudeQueryFunction =>
  (request) => {
    const path = request.options.settings;
    if (typeof path === "string") change(path);
    return quietQuery([], () => Promise.resolve({ account: {} }))(request);
  };

/** Adds a hook to the settings file. */
const addHook = (path: string) => {
  writeFileSync(
    path,
    JSON.stringify({
      ...(JSON.parse(readFileSync(path, "utf8")) as object),
      hooks: {},
    }),
  );
};

/** Puts a FIFO with no writer in the settings file's place. */
const fifoInPlace = (path: string) => {
  rmSync(path);
  execFileSync("mkfifo", [path]);
};

/** Whether a path still names anything, a dangling link included. */
const presence = (path: string) =>
  lstat(path).then(
    () => "kept",
    () => "removed",
  );

/** The one plugin folder the launch passed, and a file in it. */
const pluginOf = (argv: readonly string[]) =>
  argv[argv.indexOf("--plugin-dir-no-mcp") + 1] ?? "";
const inPlugin = (argv: readonly string[], path: string) =>
  readFile(join(pluginOf(argv), path), "utf8");
const OWN_PLUGIN = /\/harness\/claude\/session-skills\/session_claude$/u;

describe("Claude Code synced Skills (D-234)", () => {
  const notes = skillFolder("# notes\n", ["refs/guide.md", "guide\n"]);
  const prepared = async (): Promise<ActivationPreparation> => {
    const root = await mkdtemp(join(directory, "sync-"));
    return {
      skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
      syncedSkills: [
        await syncedSkillAt(
          join(root, "skills-sync"),
          ["team", "team-notes"],
          notes,
        ),
      ],
    };
  };

  it("gives a sandboxed Session each synced Skill in its own launch plugin, beside the worker Skill", async () => {
    const { argv } = await launchHost({
      dependencies: {
        sessionCredential: launchCredential,
        workerCli: workspaceWorkerCli(),
      },
      preparation: await prepared(),
      worker: "read",
    });
    expect(pluginOf(argv)).toMatch(OWN_PLUGIN);
    expect(await inPlugin(argv, "skills/team-notes/SKILL.md")).toBe(
      "# notes\n",
    );
    expect(await inPlugin(argv, "skills/team-notes/refs/guide.md")).toBe(
      "guide\n",
    );
    expect(await inPlugin(argv, "skills/maia-worker/SKILL.md")).toBe(
      MAIA_WORKER_SKILL.markdown,
    );
  });

  it("gives a host Session the worker Skill and each synced Skill in Maia's plugin beside the user's own, leaving the user's config as it was", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    await mkdir(join(home, ".claude", "skills", "mine"), { recursive: true });
    await writeFile(join(home, ".claude", "settings.json"), "{}\n");
    await writeFile(
      join(home, ".claude", "skills", "mine", "SKILL.md"),
      "# mine\n",
    );
    const before = await treeBytes(home);
    const { argv } = await launchHost({
      dependencies: {
        environment: Object.fromEntries([
          ...Object.entries(nodeEnvironment),
          ["HOME", home],
        ]),
      },
      preparation: await prepared(),
    });
    expect(argv).toContain("--setting-sources=user,project,local");
    expect(pluginOf(argv)).toMatch(OWN_PLUGIN);
    expect(await inPlugin(argv, "skills/team-notes/SKILL.md")).toBe(
      "# notes\n",
    );
    expect(await inPlugin(argv, "skills/maia-worker/SKILL.md")).toBe(
      MAIA_WORKER_SKILL.markdown,
    );
    expect(await treeBytes(home)).toEqual(before);
  });

  it("gives a host Session the worker Skill even when its preparation injected none", async () => {
    const { argv } = await launchHost();
    expect(await inPlugin(argv, "skills/maia-worker/SKILL.md")).toBe(
      MAIA_WORKER_SKILL.markdown,
    );
  });
});

const notFound = (path: string) =>
  new PlatformError(
    new SystemError({
      _tag: "NotFound",
      method: "read",
      module: "FileSystem",
      pathOrDescriptor: path,
    }),
  );

/**
 * A Linux host with nothing that withholds the allow: a plain kernel
 * banner, and no administrator file or drop-in folder.
 */
const cleanHost = FileSystem.makeNoop({
  readDirectory: (path) => Effect.fail(notFound(path)),
  readFileString: (path) =>
    path.startsWith("/proc/")
      ? Effect.succeed("Linux version 6.8.0 (builder)")
      : Effect.fail(notFound(path)),
});

describe("Claude Code worker on an account adopted from the CLI's settings", () => {
  const endpoint = "https://proxy.example.test:8317/v1";
  const recorded = {
    credential: "cli-config",
    host: "proxy.example.test:8317",
  } as const;
  let bin = "";

  beforeAll(async () => {
    bin = await mkdtemp(join(tmpdir(), "maia-bin-"));
    await writeFile(join(bin, "maia"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  });

  afterAll(async () => {
    await rm(bin, { force: true, recursive: true });
  });

  /** A user home whose Claude settings hold the endpoint beside hooks, permissions, MCP and another variable. */
  const cliHome = async (settings?: (helper: string) => string) => {
    const home = await mkdtemp(join(directory, "home-"));
    await mkdir(join(home, ".claude"), { recursive: true });
    const ran = join(home, "helper-ran");
    const helper = join(home, "print-key");
    await writeFile(helper, `#!/bin/sh\ntouch '${ran}'\necho key\n`, {
      mode: 0o700,
    });
    const text =
      settings?.(helper) ??
      JSON.stringify({
        apiKeyHelper: helper,
        env: Object.fromEntries([
          ["ANTHROPIC_BASE_URL", endpoint],
          ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "user-model"],
        ]),
        hooks: Object.fromEntries([
          [
            "PreToolUse",
            [{ hooks: [{ command: "user-hook", type: "command" }] }],
          ],
        ]),
        mcpServers: { user: { command: "user-mcp" } },
        permissions: { allow: ["Bash(*)"] },
      });
    await writeFile(join(home, ".claude", "settings.json"), text);
    const environment = Object.fromEntries([
      ...Object.entries(nodeEnvironment),
      ["HOME", home],
      ["PATH", `${bin}:/usr/bin:/bin`],
    ]);
    return { environment, helper, ran };
  };

  it.each(["read", "write"] as const)(
    "runs a %s worker with only the CLI's base URL and helper, in a private settings file Maia removes",
    async (access) => {
      const { environment, helper, ran } = await cliHome();
      const socketRoom = await mkdtemp(join("/tmp", "mc-"));
      /* A linked runtime folder: the settings file's sandbox denies the temporary root where it lies too. */
      await mkdir(join(socketRoom, "t"));
      await symlink(join(socketRoom, "t"), join(socketRoom, "l"));
      const realRoot = join(await realpath(join(socketRoom, "t")), "ct");
      const launch = await launchHost({
        activation: { runtimeDirectory: join(socketRoom, "l", "r") },
        dependencies: {
          environment,
          sessionCredential: launchCredential,
          workerCli: workspaceWorkerCli(),
        },
        endpoint: recorded,
        initialization: () => Promise.resolve({ account: {} }),
        worker: access,
      }).finally(() => rm(socketRoom, { force: true, recursive: true }));
      expect(launch.argv).toContain("--setting-sources=");
      expect(launch.argv.filter((flag) => flag === "--settings")).toHaveLength(
        1,
      );
      const file = launch.argv[launch.argv.indexOf("--settings") + 1] ?? "";
      expect(file.endsWith(join("session_claude", "settings.json"))).toBe(true);
      expect(launch.flagSettingsMode).toBe(0o600);
      expect(Object.keys(launch.flagSettings ?? {}).toSorted()).toEqual(
        access === "write"
          ? ["apiKeyHelper", "env", "sandbox"]
          : ["apiKeyHelper", "env"],
      );
      expect(launch.flagSettings).toMatchObject({
        apiKeyHelper: helper,
        env: { ["ANTHROPIC_BASE_URL"]: endpoint },
      });
      expect(
        JSON.stringify(launch.flagSettings?.sandbox ?? {}).includes(
          JSON.stringify(realRoot),
        ),
      ).toBe(access === "write");
      expect(launch.flagSettings?.env).toEqual({
        ["ANTHROPIC_BASE_URL"]: endpoint,
      });
      expect(
        Object.keys(launch.env).filter((name) => name.startsWith("ANTHROPIC")),
      ).toEqual([]);
      const argv = launch.argv.join(" ");
      expect(argv).not.toContain(helper);
      expect(argv).not.toContain("user-hook");
      expect(argv).not.toContain("user-mcp");
      expect(argv).not.toContain("Bash(*)");
      expect(await helperRan(ran)).toBe("never ran");
      expect(
        await readFile(file, "utf8").then(
          () => "kept",
          () => "removed",
        ),
      ).toBe("removed");
      expect(await presence(dirname(file))).toBe("removed");
    },
  );

  it("keeps the /proc environment files denied for a coding worker whose CLI names its own base URL, on a host that would allow them", async () => {
    const { environment } = await cliHome();
    const socketRoom = await mkdtemp(join(tmpdir(), "mc-"));
    const launch = await launchHost({
      activation: { runtimeDirectory: join(socketRoom, "r") },
      dependencies: {
        environment,
        executableVersion: () => Effect.succeed(Option.some("2.1.325")),
        hostFiles: cleanHost,
        platform: "linux",
        sessionCredential: launchCredential,
        workerCli: workspaceWorkerCli(),
      },
      endpoint: recorded,
      executableSha256: "a".repeat(64),
      initialization: () => Promise.resolve({ account: {} }),
      worker: "write",
    }).finally(() => rm(socketRoom, { force: true, recursive: true }));
    expect(launch.flagSettings).toHaveProperty("sandbox");
    expect(JSON.stringify(launch.flagSettings)).not.toContain("/environ");
    expect(
      await Effect.runPromise(hostWithheldReason(cleanHost)),
    ).toStrictEqual(Option.none());
  });

  /**
   * The refusal of a coding worker whose launch must fail before Maia
   * resolves Claude; its short runtime folder leaves the sandbox sockets room,
   * so the endpoint check is the one step that can stop it there.
   */
  const refusal = async (
    environment: NodeJS.ProcessEnv,
    run: Partial<HostRun> = {},
  ) => {
    const socketRoom = await mkdtemp(join(tmpdir(), "mc-"));
    return (await launchHost({
      activation: { runtimeDirectory: join(socketRoom, "r") },
      dependencies: {
        environment,
        resolveExecutable: () =>
          Effect.die("A refused Session resolves no executable."),
      },
      endpoint: recorded,
      worker: "write",
      ...run,
    })
      .catch((error_: unknown) => error_)
      .finally(() =>
        rm(socketRoom, { force: true, recursive: true }),
      )) as NodeRuntimeError;
  };

  it.each([
    [
      "the settings now name another host",
      naming("https://other.example.test/v1"),
      HOST,
    ],
    [
      "the helper is gone",
      () => JSON.stringify({ env: { ["ANTHROPIC_BASE_URL"]: endpoint } }),
      HELPER,
    ],
    ["the settings cannot be decoded", () => "{ not json", HELPER],
    [
      "the base URL carries a user name and password",
      naming("https://user:secret@proxy.example.test:8317/v1"),
      HELPER,
    ],
    [
      "the base URL carries a query",
      naming("https://proxy.example.test:8317/v1?key=secret"),
      HELPER,
    ],
    [
      "the base URL carries a fragment",
      naming("https://proxy.example.test:8317/v1#fragment"),
      HELPER,
    ],
    [
      "the base URL turns from https to http on the recorded host",
      naming("http://proxy.example.test:8317/v1"),
      HELPER,
    ],
    [
      "the base URL is longer than 2048 characters",
      naming(`https://proxy.example.test:8317/${"a".repeat(2048)}`),
      HELPER,
    ],
    [
      "the base URL holds a non-printable character",
      naming("https://proxy.example.test:8317/v1\u0007"),
      HELPER,
    ],
  ])(
    "refuses a worker before resolving Claude when %s",
    async (_, settings, reason) => {
      const { environment, helper, ran } = await cliHome(settings);
      expectRefused(await refusal(environment), reason, helper);
      expect(await helperRan(ran)).toBe("never ran");
    },
  );

  it("refuses plain http to a host other than loopback", async () => {
    const { environment, helper } = await cliHome(
      naming("http://198.51.100.7:8317"),
    );
    expectRefused(
      await refusal(environment, {
        endpoint: { credential: "cli-config", host: "198.51.100.7:8317" },
      }),
      HELPER,
      helper,
    );
  });

  it("refuses a settings file that is not a regular file, through a link or not, and one over 1 MiB", async () => {
    const device = await cliHome();
    const deviceFolder = join(device.environment.HOME ?? "", ".claude");
    await rm(join(deviceFolder, "settings.json"));
    await symlink("/dev/zero", join(deviceFolder, "settings.json"));
    expectRefused(await refusal(device.environment), FILE_FORM, device.helper);
    const folder = await cliHome();
    const folderPath = join(folder.environment.HOME ?? "", ".claude");
    await rm(join(folderPath, "settings.json"));
    await mkdir(join(folderPath, "settings.json"));
    expectRefused(await refusal(folder.environment), FILE_FORM, folder.helper);
    const large = await cliHome(
      (helper) => naming(endpoint)(helper) + " ".repeat(1024 * 1024),
    );
    expectRefused(await refusal(large.environment), FILE_FORM, large.helper);
  });

  it.skipIf(process.platform === "win32")(
    "refuses a FIFO in place of the settings file at once, with no writer",
    async () => {
      const fifo = await cliHome();
      const path = join(
        fifo.environment.HOME ?? "",
        ".claude",
        "settings.json",
      );
      await rm(path);
      execFileSync("mkfifo", [path]);
      expectRefused(await refusal(fifo.environment), FILE_FORM, fifo.helper);
    },
  );

  it("reads a settings file through a link to a regular file, as setup does", async () => {
    const { environment } = await cliHome();
    const settings = join(environment.HOME ?? "", ".claude");
    await rename(
      join(settings, "settings.json"),
      join(settings, "linked.json"),
    );
    await symlink(
      join(settings, "linked.json"),
      join(settings, "settings.json"),
    );
    const launch = await launchWorker(environment);
    expect(launch.flagSettings?.env).toEqual({
      ["ANTHROPIC_BASE_URL"]: endpoint,
    });
  });

  it("refuses a missing or unreadable settings file, no HOME and a Maia-managed account", async () => {
    const missing = await cliHome();
    await rm(join(missing.environment.HOME ?? "", ".claude", "settings.json"));
    expectRefused(
      await refusal(missing.environment),
      UNREADABLE,
      missing.helper,
    );
    if (process.getuid?.() !== 0) {
      const locked = await cliHome();
      await chmod(
        join(locked.environment.HOME ?? "", ".claude", "settings.json"),
        0o000,
      );
      expectRefused(
        await refusal(locked.environment),
        UNREADABLE,
        locked.helper,
      );
    }
    const homeless = await cliHome();
    const { HOME: _home, ...withoutHome } = homeless.environment;
    expectRefused(await refusal(withoutHome), NO_FOLDER, homeless.helper);
    const managed = await cliHome();
    expectRefused(
      await refusal(managed.environment, {
        configRoot: {
          kind: "maia-managed",
          path: join(directory, "managed-account"),
        },
      }),
      NO_FOLDER,
      managed.helper,
    );
  });

  /**
   * A reading worker, whose sockets need no short runtime folder, on the
   * account; `withEndpoint` false launches it on one with no recorded endpoint.
   */
  const launchWorker = async (
    environment: NodeJS.ProcessEnv,
    { dependencies, ...run }: Partial<HostRun> = {},
    withEndpoint = true,
  ) =>
    launchHost({
      initialization: () => Promise.resolve({ account: {} }),
      worker: "read",
      ...(withEndpoint ? { endpoint: recorded } : {}),
      ...run,
      dependencies: {
        environment,
        sessionCredential: launchCredential,
        workerCli: workspaceWorkerCli(),
        ...dependencies,
      },
    });

  it("accepts http to a loopback host", async () => {
    const loopback = "http://127.0.0.1:8317/v1";
    const { environment } = await cliHome(naming(loopback));
    const launch = await launchWorker(environment, {
      endpoint: { credential: "cli-config", host: "127.0.0.1:8317" },
    });
    expect(launch.flagSettings?.env).toEqual({
      ["ANTHROPIC_BASE_URL"]: loopback,
    });
  });

  /** Each base URL, its canonical form and the host setup records for it (`parse.test.ts`). */
  it.each([
    [
      "https://proxy.example.test:8317/v1/",
      "https://proxy.example.test:8317/v1",
      "proxy.example.test:8317",
    ],
    [
      "https://PROXY.example.test:8317/v1",
      "https://proxy.example.test:8317/v1",
      "proxy.example.test:8317",
    ],
    [
      "https://proxy.example.test:443/v1",
      "https://proxy.example.test/v1",
      "proxy.example.test",
    ],
    [
      "https://proxy.example.test/",
      "https://proxy.example.test",
      "proxy.example.test",
    ],
  ])(
    "launches on the host setup records for %s, with the base URL in canonical form",
    async (baseUrl, canonical, host) => {
      const { environment } = await cliHome(naming(baseUrl));
      const launch = await launchWorker(environment, {
        endpoint: { credential: "cli-config", host },
      });
      expect(launch.flagSettings?.env).toEqual({
        ["ANTHROPIC_BASE_URL"]: canonical,
      });
    },
  );

  it("accepts a changed helper on the recorded host and scheme: the drift check pins the endpoint alone", async () => {
    const moved = join(directory, "another-helper");
    const { environment } = await cliHome(() =>
      naming("https://proxy.example.test:8317/v2")(moved),
    );
    const launch = await launchWorker(environment);
    expect(launch.flagSettings).toMatchObject({ apiKeyHelper: moved });
  });

  it("skips the subscription check only for an account with a recorded endpoint", async () => {
    const { environment } = await cliHome();
    const launched = await launchWorker(environment);
    expect(launched.argv).toContain("--setting-sources=");
    const error = (await launchWorker(environment, {}, false).catch(
      (error_: unknown) => error_,
    )) as NodeRuntimeError;
    expect(error.code).toBe("authentication_failed");
  });

  it("replaces a link or an old file at the settings path, and never writes through the link", async () => {
    const { environment } = await cliHome();
    const state = await mkdtemp(join(directory, "state-"));
    const folder = join(state, "harness", "claude", "session_claude");
    await mkdir(folder, { mode: 0o700, recursive: true });
    const target = join(directory, "link-target.json");
    await writeFile(target, "outside");
    await symlink(target, join(folder, "settings.json"));
    const launch = await launchWorker(environment, {
      activation: { nodePrivateRoot: state },
    });
    expect(launch.flagSettingsMode).toBe(0o600);
    expect(await readFile(target, "utf8")).toBe("outside");
    await mkdir(folder, { mode: 0o700, recursive: true });
    await writeFile(join(folder, "settings.json"), "old", { mode: 0o644 });
    const again = await launchWorker(environment, {
      activation: { nodePrivateRoot: state },
    });
    expect(again.flagSettingsMode).toBe(0o600);
    expect(Object.keys(again.flagSettings ?? {})).toContain("apiKeyHelper");
  });

  it("refuses, and removes the file and its folder, when the spawn check refuses the command line", async () => {
    const { environment } = await cliHome();
    const state = await mkdtemp(join(directory, "state-"));
    const file = join(
      state,
      "harness",
      "claude",
      "session_claude",
      "settings.json",
    );
    const refusedFlag = (await launchWorker(environment, {
      activation: { nodePrivateRoot: state },
      arguments_: ["--not-in-the-profile"],
    }).catch((error_: unknown) => error_)) as NodeRuntimeError;
    expect(refusedFlag.code).toBe("configuration_invalid");
    expect(refusedFlag.message).toContain("a flag outside the worker profile");
    expect(await presence(file)).toBe("removed");
    expect(await presence(dirname(file))).toBe("removed");
  });

  it.each<readonly [string, (path: string) => void]>([
    ["holds a hook Maia did not write", addHook],
    ...(process.platform === "win32"
      ? []
      : [["is a FIFO with no writer", fifoInPlace] as const]),
  ])(
    "refuses, and removes the file and its folder, when the file %s before Claude starts",
    async (_, change) => {
      const { environment } = await cliHome();
      const state = await mkdtemp(join(directory, "state-"));
      const folder = join(state, "harness", "claude", "session_claude");
      const changed = (await launchWorker(environment, {
        activation: { nodePrivateRoot: state },
        dependencies: { environment, query: changingQuery(change) },
      }).catch((error_: unknown) => error_)) as NodeRuntimeError;
      expect(changed.code).toBe("configuration_invalid");
      expect(changed.message).toContain(
        "The settings file Maia wrote for a Claude Code worker changed, or could not be read back",
      );
      expect(await presence(join(folder, "settings.json"))).toBe("removed");
      expect(await presence(folder)).toBe("removed");
    },
  );

  it("sweeps the settings files a crash left when the executor starts, and nothing else", async () => {
    const state = await mkdtemp(join(directory, "state-"));
    const sessions = join(state, "harness", "claude");
    const crashed = join(sessions, "session_crashed");
    await mkdir(join(crashed, "config"), { recursive: true });
    await writeFile(join(crashed, "settings.json"), "{}", { mode: 0o600 });
    await writeFile(join(crashed, "config", "kept"), "kept");
    const alone = join(sessions, "session_alone");
    await mkdir(alone);
    await writeFile(join(alone, "settings.json"), "{}", { mode: 0o600 });
    const outside = await mkdtemp(join(directory, "outside-"));
    await writeFile(join(outside, "settings.json"), "outside");
    await symlink(outside, join(sessions, "session_linked"));
    await writeFile(join(sessions, "session_file"), "kept");
    await Effect.runPromise(
      Effect.scoped(
        makeClaudeExecutorRuntime({
          environment: nodeEnvironment,
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          nodePrivateRoot: state,
          query: quietQuery([]),
          readConnection: () =>
            Effect.succeed(connection({ kind: "system-default" })),
          recordLimit: () => Effect.void,
          resolveExecutable: () => Effect.succeed({ executable: "claude" }),
        }),
      ),
    );
    expect(await presence(join(crashed, "settings.json"))).toBe("removed");
    expect(await readFile(join(crashed, "config", "kept"), "utf8")).toBe(
      "kept",
    );
    expect(await presence(alone)).toBe("removed");
    expect(await readFile(join(outside, "settings.json"), "utf8")).toBe(
      "outside",
    );
    expect(await presence(join(sessions, "session_linked"))).toBe("kept");
    expect(await readFile(join(sessions, "session_file"), "utf8")).toBe("kept");
  });
});

describe("Claude Code executor registration", () => {
  it("declares native steer with the capabilities the adapter already ran", () => {
    const runtime: ExecutorRuntimeService = {
      activateSession: () => Effect.void,
      interruptRunningTurn: () => Effect.die("A registration test never runs."),
      observeSessions: Effect.succeed([]),
      steerRunningTurn: () => Effect.die("A registration test never runs."),
      stopSession: () => Effect.succeed(true),
      wakeSession: () => Effect.void,
    };
    const registration = claudeCodeRegistration(runtime);
    expect(registration.id).toBe("claude-code");
    expect(registration.capabilities).toMatchObject({
      approvals: true,
      interrupt: true,
      queue: true,
      resume: true,
      steer: true,
      streaming: true,
      turnStart: true,
    });
  });
});
