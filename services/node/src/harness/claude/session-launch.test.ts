import { query, type SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";

import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  claudeHostOptions,
  claudeHostPermission,
  claudeSessionLaunchRequest,
  hostPermissionValid,
  requireExpectedClaudeHostSpawn,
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
    expect(request.limits).toMatchObject({
      maximumMemoryBytes: 4 * 1024 * 1024 * 1024,
      maximumProcessCount: 128,
    });
    const sandboxed = claudeSessionLaunchRequest({
      activation: sandboxedActivation,
      environment: {},
      readDenials: ["/home/u/.maia/auth.json"],
      spawn: spawnRequest(planned),
    });
    expect(sandboxed.filesystem).toBeUndefined();
    expect(sandboxed.readDenials).toEqual(["/home/u/.maia/auth.json"]);
  });
});
