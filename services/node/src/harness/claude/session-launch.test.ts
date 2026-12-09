import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type Options,
  query,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import { sessionTemporaryDirectory } from "../../runtime/session-temporary/index.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import type { GatewayLaunch } from "../gateway/index.js";
import { WORKER_MCP_SERVER } from "../worker-mcp/index.js";

import {
  CLAUDE_WORKER_SKILL,
  claudeEndpointSettings,
  claudeHostOptions,
  claudeHostPermission,
  claudeSessionLaunchRequest,
  claudeSessionOptions,
  claudeWorkerPlugin,
  claudeWorkerSandbox,
  hostPermissionValid,
  requireExpectedClaudeHostSpawn,
  requireExpectedClaudeSpawn,
} from "./session-launch.js";

const SESSION = "11111111-2222-4333-8444-555555555555";

const activation = (
  extra: Partial<ExecutorSessionActivationInput> = {},
): ExecutorSessionActivationInput =>
  ({
    access: "write",
    executor: { connectionId: "connection_claude", kind: "claude-code" },
    hostAuthority: { permission: "acceptEdits" },
    request: { kind: "start" },
    workingDirectory: "/home/user/checkout",
    ...extra,
  }) as ExecutorSessionActivationInput;

const sandboxedActivation = {
  access: "read",
  commandId: "command_claude",
  executor: { connectionId: "connection_claude", kind: "claude-code" },
  request: { kind: "start" },
  sessionId: "session_claude",
  workingDirectory: "/home/user/checkout",
  workspaceId: "workspace_claude",
} as ExecutorSessionActivationInput;

const spawnRequest = (arguments_: readonly string[]): SpawnOptions => ({
  args: [...arguments_],
  command: "/usr/bin/claude",
  cwd: "/home/user/checkout",
  env: {},
  signal: new AbortController().signal,
});

const planned = [
  "--output-format",
  "stream-json",
  "--verbose",
  "--input-format",
  "stream-json",
  "--permission-mode",
  "acceptEdits",
  "--permission-prompt-tool",
  "stdio",
  "--setting-sources=user,project,local",
  "--include-partial-messages",
  "--replay-user-messages",
  `--session-id=${SESSION}`,
];

const otherSpawn = (patch: Partial<SpawnOptions>) =>
  requireExpectedClaudeHostSpawn(
    { ...spawnRequest(planned), ...patch },
    {
      activation: activation(),
      executable: "/usr/bin/claude",
      sessionUuid: SESSION,
    },
  );

const decide = (arguments_: readonly string[], input = activation()) => {
  const decision = requireExpectedClaudeHostSpawn(spawnRequest(arguments_), {
    activation: input,
    executable: "/usr/bin/claude",
    sessionUuid: SESSION,
  });
  return "code" in decision ? decision.code : "admitted";
};

const withMode = (mode: string) =>
  planned.map((flag) => (flag === "acceptEdits" ? mode : flag));

describe("Claude host-authority launch", () => {
  it("builds the user's profile: settings sources and the caller's permission, no Maia sandbox, hooks or tools", () => {
    const options = claudeHostOptions({
      activation: activation({
        hostAuthority: { permission: "bypassPermissions" },
      }),
      canUseTool: () => Promise.resolve({ behavior: "deny", message: "no" }),
      environment: {},
      executable: "/usr/bin/claude",
      sessionUuid: SESSION,
      spawn: () => {
        throw new Error("not spawned");
      },
    });
    expect(options).toMatchObject({
      allowDangerouslySkipPermissions: true,
      cwd: "/home/user/checkout",
      permissionMode: "bypassPermissions",
      sessionId: SESSION,
      settingSources: ["user", "project", "local"],
    });
    expect(Object.keys(options.extraArgs ?? {})).toEqual([
      "replay-user-messages",
    ]);
    expect(
      [
        "allowedTools",
        "disallowedTools",
        "hooks",
        "mcpServers",
        "plugins",
        "sandbox",
        "strictMcpConfig",
        "tools",
      ].filter((key) => key in options),
    ).toEqual([]);
  });

  it("never defaults to bypass: no permission asks Maia's approvals and only a stored bypass admits the flags", () => {
    const options = claudeHostOptions({
      activation: activation({ hostAuthority: {} }),
      canUseTool: () => Promise.resolve({ behavior: "deny", message: "no" }),
      environment: {},
      executable: "/usr/bin/claude",
      sessionUuid: SESSION,
      spawn: () => {
        throw new Error("not spawned");
      },
    });
    expect(options).not.toHaveProperty("permissionMode");
    expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
    expect(options.canUseTool).toBeTypeOf("function");

    const bypass = [
      ...withMode("bypassPermissions"),
      "--allow-dangerously-skip-permissions",
    ];
    const stored = (permission?: string) =>
      activation({
        hostAuthority: permission === undefined ? {} : { permission },
      });
    expect(decide(withMode("default"), stored())).toBe("admitted");
    expect(decide(bypass, stored())).not.toBe("admitted");
    expect(decide(bypass, stored("acceptEdits"))).not.toBe("admitted");
    expect(decide(bypass, stored("bypassPermissions"))).toBe("admitted");
  });

  it("names only the permission modes Claude Code defines", () => {
    expect(claudeHostPermission("plan")).toBe("plan");
    expect(claudeHostPermission("on-request")).toBeUndefined();
    expect(hostPermissionValid(activation({ hostAuthority: {} }))).toBe(true);
    expect(
      hostPermissionValid(
        activation({ hostAuthority: { permission: "never" } }),
      ),
    ).toBe(false);
  });

  it("admits exactly the planned command line, in any order", () => {
    expect(decide(planned)).toBe("admitted");
    expect(decide(planned.toReversed())).toBe("configuration_invalid");
    expect(
      decide([
        "--session-id=" + SESSION,
        "--replay-user-messages",
        "--include-partial-messages",
        "--setting-sources=user,project,local",
        "--permission-mode",
        "acceptEdits",
        "--permission-prompt-tool",
        "stdio",
        "--input-format",
        "stream-json",
        "--verbose",
        "--output-format",
        "stream-json",
      ]),
    ).toBe("admitted");
  });

  it("refuses an added, repeated, missing or changed flag", () => {
    const refusals = [
      [...planned, "--settings", "{}"],
      [...planned, "--mcp-config", "{}"],
      [...planned, "--tools", "Bash"],
      [...planned, "--plugin-dir-no-mcp", "/x"],
      [...planned, "--permission-mode", "bypassPermissions"],
      [...planned, "--verbose"],
      [...planned, "--"],
      [...planned, "positional"],
      planned.filter((argument) => argument !== "--verbose"),
      planned.map((argument) =>
        argument === "acceptEdits" ? "bypassPermissions" : argument,
      ),
      planned.map((argument) =>
        argument.startsWith("--setting-sources")
          ? "--setting-sources="
          : argument,
      ),
      [...planned, "--allow-dangerously-skip-permissions"],
    ];
    expect(refusals.map((arguments_) => decide(arguments_))).toEqual(
      refusals.map(() => "configuration_invalid"),
    );
  });

  it("refuses another executable or working directory", () => {
    expect(otherSpawn({ command: "/tmp/claude" })).toMatchObject({
      code: "configuration_invalid",
    });
    expect(otherSpawn({ cwd: "/home/user" })).toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("admits the command line the installed Agent SDK writes for each host profile", () => {
    const profiles: readonly Partial<ExecutorSessionActivationInput>[] = [
      { hostAuthority: { permission: "acceptEdits" } },
      { hostAuthority: { permission: "bypassPermissions" } },
      { hostAuthority: {} },
      {
        executor: {
          connectionId: "connection_claude",
          effort: "high",
          kind: "claude-code",
        },
        hostAuthority: { permission: "plan" },
        request: {
          kind: "resume",
          runtimeSessionId: SESSION,
          runtimeThreadId: SESSION,
        },
      },
    ];
    const decisions = profiles.flatMap((profile) => {
      const input = activation(profile);
      const captured: SpawnOptions[] = [];
      expect(() =>
        query({
          options: claudeHostOptions({
            activation: input,
            canUseTool: () =>
              Promise.resolve({ behavior: "deny", message: "no" }),
            environment: {},
            executable: "/usr/bin/claude",
            sessionUuid: SESSION,
            spawn: (request) => {
              captured.push(request);
              throw new Error("captured");
            },
          }),
          prompt: "",
        }),
      ).toThrow("captured");
      return captured.map((request) => {
        const decision = requireExpectedClaudeHostSpawn(request, {
          activation: input,
          executable: "/usr/bin/claude",
          sessionUuid: SESSION,
        });
        return "code" in decision ? decision.code : "admitted";
      });
    });
    expect(decisions).toEqual(profiles.map(() => "admitted"));
  });

  it("gives a host-authority Session Maia's worker MCP server, reading its credential file, beside the user's own and admits exactly that config (G1)", () => {
    const workerMcp = {
      args: [
        "-c",
        "exec maia mcp --worker",
        "maia-worker-mcp",
        "--credential-file",
        "/state/session-credentials/session_claude/credential",
        "--origin",
        "http://127.0.0.1:41999",
      ],
      command: "/bin/sh",
    };
    const input = activation({ hostAuthority: {} });
    const captured: SpawnOptions[] = [];
    const options = claudeHostOptions({
      activation: input,
      canUseTool: () => Promise.resolve({ behavior: "deny", message: "no" }),
      environment: {},
      executable: "/usr/bin/claude",
      sessionUuid: SESSION,
      spawn: (request) => {
        captured.push(request);
        throw new Error("captured");
      },
      workerMcp,
    });
    expect(options.mcpServers).toEqual({ ["maia_worker"]: workerMcp });
    expect(options.settingSources).toEqual(["user", "project", "local"]);
    expect("strictMcpConfig" in options).toBe(false);
    expect(() => query({ options, prompt: "" })).toThrow("captured");
    const [request] = captured;
    if (request === undefined) throw new Error("No spawn was requested.");
    expect(request.env).not.toHaveProperty("MAIA_SESSION_CREDENTIAL");
    const expected = {
      activation: input,
      executable: "/usr/bin/claude",
      sessionUuid: SESSION,
    };
    const verdict = (
      given: SpawnOptions,
      planned: { readonly workerMcp?: typeof workerMcp },
    ) => {
      const decision = requireExpectedClaudeHostSpawn(given, {
        ...expected,
        ...planned,
      });
      return "code" in decision ? decision.code : "admitted";
    };
    expect(verdict(request, { workerMcp })).toBe("admitted");
    expect(verdict(request, {})).toBe("configuration_invalid");
    expect(
      verdict(request, { workerMcp: { ...workerMcp, command: "/bin/bash" } }),
    ).toBe("configuration_invalid");
    expect(
      verdict(request, {
        workerMcp: {
          ...workerMcp,
          args: workerMcp.args.map((argument) =>
            argument.replace("session_claude", "session_other"),
          ),
        },
      }),
    ).toBe("configuration_invalid");
  });

  it("asks the process host for the vendor-sandbox mode with no read denials and keeps the tree's limits", () => {
    const request = claudeSessionLaunchRequest({
      activation: {
        ...sandboxedActivation,
        hostAuthority: {},
      },
      environment: {},
      readDenials: ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"],
      spawn: spawnRequest(planned),
    });
    expect(request.filesystem).toBe("vendor-sandbox");
    expect(request.readDenials).toBeUndefined();
    expect(request.owner.kind).toBe("claude-code-session");
    expect(request.limits).toMatchObject({ maximumProcessCount: 128 });
    const sandboxed = claudeSessionLaunchRequest({
      activation: sandboxedActivation,
      environment: {},
      readDenials: ["/home/u/.maia/auth.json"],
      spawn: spawnRequest(planned),
    });
    expect(sandboxed.filesystem).toBeUndefined();
    expect(sandboxed.readDenials).toEqual(["/home/u/.maia/auth.json"]);
  });

  it("gives a host-authority tree the host's memory cap and keeps a sandboxed tree at 4 GiB (SELF-FU12)", () => {
    const activations: readonly ExecutorSessionActivationInput[] = [
      { ...sandboxedActivation, hostAuthority: {} },
      sandboxedActivation,
      { ...sandboxedActivation, access: "write" },
    ];
    expect(
      activations.map(
        (activation) =>
          claudeSessionLaunchRequest({
            activation,
            environment: {},
            spawn: spawnRequest(planned),
          }).limits.maximumMemoryBytes,
      ),
    ).toEqual([
      64 * 1024 * 1024 * 1024,
      4 * 1024 * 1024 * 1024,
      4 * 1024 * 1024 * 1024,
    ]);
  });
});

describe("a coding worker's sandbox and its sibling Sessions' temporary folders", () => {
  const profile = "0123456789abcdef";
  const runtimeDirectory = `/run/user/1000/maia/${profile}`;
  const sandbox = (sessionId: string) =>
    claudeWorkerSandbox({
      activation: {
        ...sandboxedActivation,
        access: "write",
        nodePrivateRoot: `/home/example/.local/state/maia/state/${profile}`,
        runtimeDirectory,
        sessionId,
      },
    }).filesystem;
  const covered = (filesystem: ReturnType<typeof sandbox>, folder: string) =>
    (filesystem?.denyRead ?? []).some(
      (path) => folder === path || folder.startsWith(`${path}/`),
    );

  it("denies the shared ct tree and re-allows only its own folder", () => {
    const own = sandbox("session_a");
    const sibling = sessionTemporaryDirectory({
      runtimeDirectory,
      sessionId: "session_b",
    });
    const otherProfile = sessionTemporaryDirectory({
      runtimeDirectory: "/run/user/1000/maia/fedcba9876543210",
      sessionId: "session_a",
    });
    const mine = sessionTemporaryDirectory({
      runtimeDirectory,
      sessionId: "session_a",
    });
    expect(own?.denyRead).toContain("/run/user/1000/maia/ct");
    expect([sibling, otherProfile, mine].every((f) => covered(own, f))).toBe(
      true,
    );
    expect(own?.allowRead).toContain(mine);
    expect(own?.allowWrite).toContain(mine);
    expect(own?.allowRead).not.toContain(sibling);
    expect(own?.allowWrite).not.toContain(otherProfile);
  });
});

const refuseEverything: NonNullable<Options["canUseTool"]> = () =>
  Promise.resolve({ behavior: "deny", message: "no one to ask" });

describe("Claude coding worker permission callback", () => {
  const worker = (extra: Partial<Parameters<typeof claudeSessionOptions>[0]>) =>
    claudeSessionOptions({
      activation: {
        ...sandboxedActivation,
        access: "write",
        nodePrivateRoot: "/home/user/private",
        runtimeDirectory: "/run/user/1000/maia/0123456789abcdef",
      },
      canUseTool: refuseEverything,
      environment: {},
      executable: "/usr/bin/claude",
      guard: () => Promise.resolve({}),
      sessionUuid: SESSION,
      spawn: () => {
        throw new Error("not spawned");
      },
      ...extra,
    });

  it("carries the callback only when questions are on, so Claude keeps AskUserQuestion", () => {
    expect(worker({ questions: true }).canUseTool).toBe(refuseEverything);
    expect(worker({ questions: true }).tools).toContain("AskUserQuestion");
    expect(worker({ questions: false })).not.toHaveProperty("canUseTool");
    expect(worker({})).not.toHaveProperty("canUseTool");
  });

  it("gives a worker with Maia's MCP server ToolSearch, so a group's tools are callable in the turn that loads them", () => {
    const workerMcp = { args: ["mcp", "--worker"], command: "/usr/bin/maia" };
    const withMcp = worker({ workerMcp });
    expect(withMcp.tools).toContain("ToolSearch");
    expect(withMcp.allowedTools).toContain("ToolSearch");
    expect(worker({}).tools).not.toContain("ToolSearch");
  });

  it("gives a reading worker no callback even when an approvals service exists", () => {
    const reading = worker({
      activation: {
        ...sandboxedActivation,
        access: "read",
        nodePrivateRoot: "/home/user/private",
        runtimeDirectory: "/run/user/1000/maia/0123456789abcdef",
      },
      questions: true,
    });
    expect(reading).not.toHaveProperty("canUseTool");
    expect(reading.tools).not.toContain("AskUserQuestion");
  });

  const SANDBOX_FLAGS = [
    "--setting-sources=",
    "--permission-mode",
    "dontAsk",
    `--session-id=${SESSION}`,
  ];
  const decideWorker = (flags: readonly string[], questions?: boolean) => {
    const decision = requireExpectedClaudeSpawn(spawnRequest(flags), {
      access: "read",
      executable: "/usr/bin/claude",
      readDenials: [],
      ...(questions === undefined ? {} : { questions }),
      session: { id: SESSION, resumed: false },
      workingDirectory: "/home/user/checkout",
    });
    return "code" in decision ? decision.code : "admitted";
  };

  it("admits one stdio permission tool when questions are on and none otherwise", () => {
    const prompt = ["--permission-prompt-tool", "stdio"];
    expect(decideWorker([...SANDBOX_FLAGS, ...prompt], true)).toBe("admitted");
    expect(decideWorker(SANDBOX_FLAGS, true)).toBe("configuration_invalid");
    expect(decideWorker([...SANDBOX_FLAGS, ...prompt])).toBe(
      "configuration_invalid",
    );
    expect(decideWorker(SANDBOX_FLAGS)).toBe("admitted");
    // The helper plans a reading worker: it never carries the flag.
    expect(decideWorker([...SANDBOX_FLAGS, ...prompt], false)).toBe(
      "configuration_invalid",
    );
    expect(decideWorker([...SANDBOX_FLAGS, ...prompt, ...prompt], true)).toBe(
      "configuration_invalid",
    );
    expect(
      decideWorker([...SANDBOX_FLAGS, "--permission-prompt-tool", "mcp"], true),
    ).toBe("configuration_invalid");
  });
});

describe("Claude coding sandbox", () => {
  const coding = {
    ...sandboxedActivation,
    access: "write",
    nodePrivateRoot: "/home/user/.maia",
    runtimeDirectory: "/run/user/1000/maia/node/session",
  } as ExecutorSessionActivationInput;

  it("keeps today's settings unless the mitigation applies", () => {
    const sandbox = claudeWorkerSandbox({ activation: coding });
    expect(sandbox.filesystem?.allowRead).toEqual([
      "/home/user/checkout",
      expect.any(String),
    ]);
    expect(sandbox).not.toHaveProperty("enableWeakerNestedSandbox");
  });

  it("denies writes to the Node's state folder too, so the worktree's write grant never reopens it", () => {
    const sandbox = claudeWorkerSandbox({
      activation: coding,
      readDenials: ["/home/user/checkout/.maia-state"],
    });
    expect(sandbox.filesystem?.denyWrite).toEqual([
      "/home/user/checkout/.maia-state",
    ]);
  });

  it("re-allows the per-process environment files and pins Claude's own procfs when it applies", () => {
    const sandbox = claudeWorkerSandbox({
      activation: coding,
      procEnvironMitigation: true,
    });
    expect(sandbox.filesystem?.allowRead).toContain("/proc/[0-9]*/environ");
    expect(sandbox.filesystem?.allowRead).toContain(
      "/proc/self/task/*/environ",
    );
    expect(sandbox.enableWeakerNestedSandbox).toBe(false);
    expect(sandbox.filesystem?.denyRead).toContain("/home");
    expect(sandbox.failIfUnavailable).toBe(true);
  });

  it("gives a reading Session no sandbox, whatever the mitigation says", () => {
    const options = claudeSessionOptions({
      activation: sandboxedActivation,
      environment: {},
      executable: "/usr/bin/claude",
      guard: () => Promise.resolve({}),
      procEnvironMitigation: true,
      sessionUuid: SESSION,
      spawn: () => {
        throw new Error("not spawned");
      },
    });
    expect(options.sandbox).toBeUndefined();
  });
});

/** The options of a sandboxed Session whose activation carries `extra`. */
const worker = (extra: Partial<ExecutorSessionActivationInput>) =>
  claudeSessionOptions({
    activation: { ...sandboxedActivation, ...extra },
    environment: {},
    executable: "/usr/bin/claude",
    guard: () => Promise.resolve({}),
    sessionUuid: SESSION,
    spawn: () => {
      throw new Error("not spawned");
    },
  });

/** The options of a host-authority Session whose activation carries `extra`. */
const host = (extra: Partial<ExecutorSessionActivationInput>) =>
  claudeHostOptions({
    activation: activation(extra),
    canUseTool: () => Promise.resolve({ behavior: "deny", message: "no" }),
    environment: {},
    executable: "/usr/bin/claude",
    sessionUuid: SESSION,
    spawn: () => {
      throw new Error("not spawned");
    },
  });

describe("the system prompt of a Claude Session", () => {
  const PROJECT_BLOCK =
    '<maia-project-instructions project="project_01" revision="2">\nRun the tests.\n</maia-project-instructions>';
  const AGENT = "Report only defects.";
  const agentExecutor = {
    connectionId: "connection_claude",
    instruction: AGENT,
    kind: "claude-code",
  } as const;
  it("puts the Project's instructions ahead of the Agent's instruction, in a sandboxed and a host-authority Session", () => {
    const given = {
      executor: agentExecutor,
      projectInstructions: PROJECT_BLOCK,
    };
    expect(worker(given).systemPrompt).toBe(`${PROJECT_BLOCK}\n\n${AGENT}`);
    expect(host(given).systemPrompt).toBe(`${PROJECT_BLOCK}\n\n${AGENT}`);
  });

  it("appends the Project's instructions to the engine's default prompt for a Session without an Agent instruction", () => {
    const given = { projectInstructions: PROJECT_BLOCK };
    const appended = {
      append: PROJECT_BLOCK,
      preset: "claude_code",
      type: "preset",
    };
    expect(worker(given).systemPrompt).toEqual(appended);
    expect(host(given).systemPrompt).toEqual(appended);
  });

  it("keeps the Agent's instruction as the whole prompt when the Project has no instructions", () => {
    expect(worker({ executor: agentExecutor }).systemPrompt).toBe(AGENT);
    expect(host({ executor: agentExecutor }).systemPrompt).toBe(AGENT);
  });

  it("leaves a Session with neither on the SDK default", () => {
    expect(worker({})).not.toHaveProperty("systemPrompt");
    expect(host({})).not.toHaveProperty("systemPrompt");
  });

  it("appends the repository's own instructions after the Project's, and keeps the repository's settings out", () => {
    const REPOSITORY =
      "Instructions from the repository's AGENTS.md:\n\nUse pnpm.";
    const options = claudeSessionOptions({
      activation: {
        ...sandboxedActivation,
        projectInstructions: PROJECT_BLOCK,
      },
      environment: {},
      executable: "/usr/bin/claude",
      guard: () => Promise.resolve({}),
      repositoryInstructions: REPOSITORY,
      sessionUuid: SESSION,
      spawn: () => {
        throw new Error("not spawned");
      },
    });
    expect(options.systemPrompt).toEqual({
      append: `${PROJECT_BLOCK}\n\n${REPOSITORY}`,
      preset: "claude_code",
      type: "preset",
    });
    expect(options.settingSources).toEqual([]);
    const hosted = claudeHostOptions({
      activation: activation({ executor: agentExecutor }),
      canUseTool: () => Promise.resolve({ behavior: "deny", message: "no" }),
      environment: {},
      executable: "/usr/bin/claude",
      repositoryInstructions: REPOSITORY,
      sessionUuid: SESSION,
      spawn: () => {
        throw new Error("not spawned");
      },
    });
    expect(hosted.systemPrompt).toBe(`${REPOSITORY}\n\n${AGENT}`);
  });
});

/** The command line the installed Agent SDK writes for `options`. */
const argvOf = (
  build: (spawn: NonNullable<Options["spawnClaudeCodeProcess"]>) => Options,
): readonly string[] => {
  const captured: SpawnOptions[] = [];
  expect(() =>
    query({
      options: build((request) => {
        captured.push(request);
        throw new Error("captured");
      }),
      prompt: "",
    }),
  ).toThrow("captured");
  return captured[0]?.args ?? [];
};

/** The value right after `flag` on a command line, or undefined without it. */
const valueAfter = (argv: readonly string[], flag: string) => {
  const at = argv.indexOf(flag);
  return at < 0 ? undefined : argv[at + 1];
};

describe("the model and effort of a Claude Session", () => {
  const chosen = {
    connectionId: "connection_claude",
    effort: "xhigh",
    kind: "claude-code",
    model: "model-large-1",
  } as const;
  const workerArgv = (extra: { readonly gateway?: GatewayLaunch } = {}) =>
    argvOf((spawn) =>
      claudeSessionOptions({
        activation: { ...sandboxedActivation, executor: chosen },
        environment: {},
        executable: "/usr/bin/claude",
        guard: () => Promise.resolve({}),
        sessionUuid: SESSION,
        spawn,
        ...extra,
      }),
    );

  it("passes the model and effort on a worker's command line", () => {
    const argv = workerArgv();
    expect(valueAfter(argv, "--model")).toBe("model-large-1");
    expect(valueAfter(argv, "--effort")).toBe("xhigh");
  });

  it("leaves a gateway Session's model to the gateway environment", () => {
    const argv = workerArgv({
      gateway: {
        baseUrl: "https://gateway.example.com",
        key: Redacted.make("unused"),
        model: "model-large-1",
      },
    });
    expect(argv).not.toContain("--model");
    expect(valueAfter(argv, "--effort")).toBe("xhigh");
  });

  it("passes them on a host-authority command line, which admits that model alone", () => {
    const input = activation({ executor: chosen });
    const argv = argvOf((spawn) =>
      claudeHostOptions({
        activation: input,
        canUseTool: () => Promise.resolve({ behavior: "deny", message: "no" }),
        environment: {},
        executable: "/usr/bin/claude",
        sessionUuid: SESSION,
        spawn,
      }),
    );
    expect(valueAfter(argv, "--model")).toBe("model-large-1");
    expect(valueAfter(argv, "--effort")).toBe("xhigh");
    expect(decide(argv, input)).toBe("admitted");
    expect(
      decide(
        argv.map((argument) =>
          argument === "model-large-1" ? "model-other" : argument,
        ),
        input,
      ),
    ).toBe("configuration_invalid");
    expect(decide([...planned, "--model", "model-large-1"])).toBe(
      "configuration_invalid",
    );
  });
});

describe("a worker on an account adopted from the CLI's settings", () => {
  const coding = {
    ...sandboxedActivation,
    access: "write",
    nodePrivateRoot: "/home/user/.maia",
    runtimeDirectory: "/run/user/1000/maia/node/session",
  } as ExecutorSessionActivationInput;
  const file = "/home/user/.maia/harness/claude/session_claude/settings.json";
  const codingArgv = (settingsFile?: string) =>
    argvOf((spawn) =>
      claudeSessionOptions({
        activation: coding,
        environment: {},
        executable: "/usr/bin/claude",
        guard: () => Promise.resolve({}),
        sessionUuid: SESSION,
        ...(settingsFile === undefined ? {} : { settingsFile }),
        spawn,
      }),
    );
  const content = claudeEndpointSettings({
    activation: coding,
    endpoint: {
      apiKeyHelper: "/opt/print-key",
      baseUrl: "https://proxy.example.test/v1",
    },
    environment: {},
  });
  /**
   * Whether the spawn check admits `argv` while the file holds `written`,
   * `"unreadable"` for a file Maia could not read back; `planned` false
   * checks it against an account without the file.
   */
  const decideCoding = (
    argv: readonly string[],
    planned = true,
    written = content,
  ) => {
    const decision = requireExpectedClaudeSpawn(spawnRequest(argv), {
      access: "write",
      executable: "/usr/bin/claude",
      readDenials: [],
      session: { id: SESSION, resumed: false },
      ...(planned
        ? {
            settingsFile: {
              path: file,
              planned: content,
              ...(written === "unreadable" ? {} : { written }),
            },
          }
        : {}),
      workingDirectory: "/home/user/checkout",
    });
    return "code" in decision ? decision.code : "admitted";
  };

  it("fills the file with the base URL, the helper and the coding sandbox, nothing else", () => {
    const settings = JSON.parse(
      claudeEndpointSettings({
        activation: coding,
        endpoint: {
          apiKeyHelper: "/opt/print-key",
          baseUrl: "https://proxy.example.test/v1",
        },
        environment: {},
      }),
    ) as Record<string, unknown>;
    expect(Object.keys(settings).toSorted()).toEqual([
      "apiKeyHelper",
      "env",
      "sandbox",
    ]);
    expect(settings.env).toEqual({
      ["ANTHROPIC_BASE_URL"]: "https://proxy.example.test/v1",
    });
    expect(settings.sandbox).toEqual(
      claudeWorkerSandbox({ activation: coding }),
    );
  });

  it("admits the one settings file the installed Agent SDK passes, with no setting source", () => {
    const argv = codingArgv(file);
    expect(argv.filter((flag) => flag === "--settings")).toHaveLength(1);
    expect(valueAfter(argv, "--settings")).toBe(file);
    expect(argv).toContain("--setting-sources=");
    expect(decideCoding(argv)).toBe("admitted");
  });

  it("refuses another file, the inline sandbox in its place, an added or repeated settings value and a setting source", () => {
    const argv = codingArgv(file);
    const swapped = (from: string, to: string) =>
      argv.map((argument) => (argument === from ? to : argument));
    expect(decideCoding(swapped(file, "/tmp/settings.json"))).toBe(
      "configuration_invalid",
    );
    expect(decideCoding(codingArgv())).toBe("configuration_invalid");
    expect(
      decideCoding([...argv, "--settings", JSON.stringify({ hooks: {} })]),
    ).toBe("configuration_invalid");
    expect(
      decideCoding(swapped("--setting-sources=", "--setting-sources=user")),
    ).toBe("configuration_invalid");
    expect(decideCoding(argv, false)).toBe("configuration_invalid");
  });

  it("refuses the file when it no longer holds what Maia planned", () => {
    const argv = codingArgv(file);
    const planned = JSON.parse(content) as Record<string, unknown>;
    expect(
      decideCoding(argv, true, JSON.stringify(planned, undefined, 2)),
    ).toBe("admitted");
    [
      JSON.stringify({ ...planned, hooks: {} }),
      JSON.stringify({ ...planned, apiKeyHelper: "/tmp/other-helper" }),
      JSON.stringify({ apiKeyHelper: "/opt/print-key", env: planned.env }),
      "{ not json",
      "unreadable",
    ].forEach((written) => {
      expect(decideCoding(argv, true, written)).toBe("configuration_invalid");
    });
  });
});

describe("Claude worker Skill plugin", () => {
  it("holds the Skill whose digest the preparation names, and no plugin for another digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-claude-skill-"));
    const plugin = (digest: string) =>
      Effect.runPromise(
        FileSystem.FileSystem.pipe(
          Effect.flatMap((files) =>
            claudeWorkerPlugin(
              files,
              { skills: [{ digest, name: MAIA_WORKER_SKILL.name }] },
              { host: false, nodePrivateRoot: root, sessionId: "session_a" },
            ),
          ),
          Effect.provide(NodeFileSystem.layer),
        ),
      );
    try {
      const injected = await plugin(MAIA_WORKER_SKILL.digest);
      expect(injected?.skills).toEqual([CLAUDE_WORKER_SKILL]);
      const received = await readFile(
        join(injected?.directory ?? "", "skills", "maia-worker", "SKILL.md"),
      );
      expect(createHash("sha256").update(received).digest("hex")).toBe(
        MAIA_WORKER_SKILL.digest,
      );
      await expect(plugin("0".repeat(64))).resolves.toBeUndefined();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

describe("Claude selected MCP servers", () => {
  it("gives a worker exactly the selected servers under their Maia keys, with their tools allowed", () => {
    const options = worker({
      executor: {
        connectionId: "connection_claude",
        kind: "claude-code",
        mcpServers: [
          {
            name: "echo",
            transport: { args: [], command: "/opt/echo", kind: "stdio" },
          },
        ],
      },
    });
    expect(options.mcpServers).toEqual({
      ["maia_mcp_echo"]: { args: [], command: "/opt/echo" },
    });
    expect(options.allowedTools).toContain("mcp__maia_mcp_echo");
    expect(options.strictMcpConfig).toBe(true);
    expect(worker({}).mcpServers).toEqual({});
  });
});

describe("the Claude worker spawn with selected MCP servers", () => {
  const sessionUuid = "6f1c8f0e-52e1-4b1f-9a8c-0d0f5f3f7a11";

  it("admits the selected MCP servers beside the worker server, and refuses a config without them or with them alone", () => {
    const workerMcp = {
      args: ["mcp", "--worker"],
      command: "/opt/maia/bin/maia",
    };
    const mcpServers = [
      {
        name: "echo",
        transport: { args: ["--quiet"], command: "/opt/echo", kind: "stdio" },
      },
      {
        name: "docs",
        transport: { kind: "http", url: "https://tools.example/mcp" },
      },
    ] as const;
    const selected = {
      ["maia_mcp_docs"]: { type: "http", url: "https://tools.example/mcp" },
      ["maia_mcp_echo"]: { args: ["--quiet"], command: "/opt/echo" },
    };
    const expected = {
      access: "read" as const,
      executable: "/opt/claude",
      mcpServers,
      readDenials: [],
      session: { id: sessionUuid, resumed: false },
      workerMcp,
      workingDirectory: "/worktree",
    };
    const spawn = (servers: readonly (readonly [string, object])[]) => ({
      args: [
        "--strict-mcp-config",
        "--mcp-config",
        JSON.stringify({ mcpServers: Object.fromEntries(servers) }),
        "--setting-sources=",
        "--permission-mode",
        "dontAsk",
        `--session-id=${sessionUuid}`,
      ],
      command: expected.executable,
      cwd: expected.workingDirectory,
      env: {},
      signal: new AbortController().signal,
    });
    /** The worker server first, then the selected servers in their order: the config the launch writes. */
    const planned = spawn([
      [WORKER_MCP_SERVER, workerMcp],
      ["maia_mcp_echo", selected.maia_mcp_echo],
      ["maia_mcp_docs", selected.maia_mcp_docs],
    ]);
    expect(requireExpectedClaudeSpawn(planned, expected)).toBe(planned);
    [
      spawn([[WORKER_MCP_SERVER, workerMcp]]),
      spawn([
        [WORKER_MCP_SERVER, workerMcp],
        ["maia_mcp_echo", selected.maia_mcp_echo],
      ]),
    ].forEach((request) => {
      expect(requireExpectedClaudeSpawn(request, expected)).toMatchObject({
        code: "configuration_invalid",
      });
    });
    const { workerMcp: _worker, ...withoutWorker } = expected;
    const alone = spawn([
      ["maia_mcp_echo", selected.maia_mcp_echo],
      ["maia_mcp_docs", selected.maia_mcp_docs],
    ]);
    expect(requireExpectedClaudeSpawn(alone, withoutWorker)).toBe(alone);
  });
});
