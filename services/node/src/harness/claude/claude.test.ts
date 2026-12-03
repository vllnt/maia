import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import type { Connection } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type {
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";

import { claudeCodeRegistration } from "./executor-runtime.js";
import {
  type ClaudeExecutorDependencies,
  type ClaudeQueryFunction,
  openClaudeConversation,
} from "./session.js";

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
  await rm(directory, { force: true, recursive: true });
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
  /** What Claude answers to initialize; a Max subscription when absent. */
  readonly initialization?: () => Promise<unknown>;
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
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    query: quietQuery(input.arguments_ ?? [], input.initialization),
    readConnection: () =>
      Effect.succeed({
        ...connection(input.configRoot ?? { kind: "system-default" }),
        ...(input.endpoint === undefined ? {} : { endpoint: input.endpoint }),
      }),
    recordLimit: () => Effect.void,
    resolveExecutable: () => Effect.succeed({ executable: claude }),
    ...input.dependencies,
  };
  return Effect.runPromise(
    Effect.scoped(
      openClaudeConversation({
        activation: runActivation(root, input),
        dependencies,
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

describe("Claude Code host-authority Session", () => {
  it("runs as the user: the allow-listed environment, the user's own Claude config and no Maia secret", async () => {
    const credentialCalls: string[] = [];
    const launch = await launchHost({
      dependencies: {
        sessionCredential: (sessionId) =>
          Effect.sync(() => {
            credentialCalls.push(sessionId);
            return Object.fromEntries([
              ["MAIA_NODE_ORIGIN", "http://127.0.0.1:41999"],
              ["MAIA_SESSION_CREDENTIAL", "c".repeat(43)],
            ]);
          }),
      },
    });
    expect(Object.keys(launch.env).toSorted()).toEqual(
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
    expect(JSON.stringify(launch)).not.toContain("c".repeat(43));
    expect(JSON.stringify(launch)).not.toContain("operator-bearer");
    expect(credentialCalls).toEqual([]);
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
        "--plugin-dir-no-mcp",
      ].filter((forbidden) => argv.includes(forbidden)),
    ).toEqual([]);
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
      const socketRoom = await mkdtemp(join(tmpdir(), "mc-"));
      const launch = await launchHost({
        activation: { runtimeDirectory: join(socketRoom, "r") },
        dependencies: {
          environment,
          sessionCredential: () =>
            Effect.succeed(
              Object.fromEntries([
                ["MAIA_NODE_ORIGIN", "http://127.0.0.1:41999"],
                ["MAIA_SESSION_CREDENTIAL", "c".repeat(43)],
              ]),
            ),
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
    },
  );

  it.each([
    [
      "the settings now name another host",
      (helper: string) =>
        JSON.stringify({
          apiKeyHelper: helper,
          env: { ["ANTHROPIC_BASE_URL"]: "https://other.example.test/v1" },
        }),
    ],
    [
      "the helper is gone",
      () => JSON.stringify({ env: { ["ANTHROPIC_BASE_URL"]: endpoint } }),
    ],
    ["the settings cannot be decoded", () => "{ not json"],
  ])(
    "refuses a worker before resolving Claude when %s",
    async (_, settings) => {
      const { environment, helper, ran } = await cliHome(settings);
      const error = (await launchHost({
        dependencies: {
          environment,
          resolveExecutable: () =>
            Effect.die("A refused Session resolves no executable."),
        },
        endpoint: recorded,
        worker: "write",
      }).catch((error_: unknown) => error_)) as NodeRuntimeError;
      expect(error.code).toBe("configuration_invalid");
      expect(error.message).not.toContain(helper);
      expect(error.message).not.toContain("example.test");
      expect(await helperRan(ran)).toBe("never ran");
    },
  );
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
