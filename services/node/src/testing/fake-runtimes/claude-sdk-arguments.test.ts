import { describe, expect, it } from "vitest";

import { sdkArguments } from "./claude-sdk-arguments.js";

describe("sdkArguments", () => {
  it("writes only the empty setting sources flag when no option is set", () => {
    expect(sdkArguments({})).toEqual(["--setting-sources="]);
  });

  it("writes the MCP servers as one JSON config and each plugin as a directory flag", () => {
    const mcpServers = { maia: { args: ["mcp"], command: "maia" } };
    expect(
      sdkArguments({
        mcpServers,
        plugins: [
          { path: "/plugins/a", type: "local" },
          { path: "/plugins/b", skipMcpDiscovery: true, type: "local" },
        ],
      }),
    ).toEqual([
      "--mcp-config",
      JSON.stringify({ mcpServers }),
      "--plugin-dir",
      "/plugins/a",
      "--plugin-dir-no-mcp",
      "/plugins/b",
      "--setting-sources=",
    ]);
  });

  it("writes the sandbox, the setting sources and the permission mode", () => {
    expect(
      sdkArguments({
        permissionMode: "plan",
        sandbox: { enabled: true },
        settingSources: ["user", "project"],
      }),
    ).toEqual([
      "--settings",
      JSON.stringify({ sandbox: { enabled: true } }),
      "--setting-sources=user,project",
      "--permission-mode",
      "plan",
    ]);
  });

  it("writes the session flags, the disallowed tools and the extra arguments in order", () => {
    expect(
      sdkArguments({
        disallowedTools: ["Bash", "Write"],
        extraArgs: { effort: "high", model: "fake" },
        resume: "session-1",
        sessionId: "session-2",
      }),
    ).toEqual([
      "--setting-sources=",
      "--resume=session-1",
      "--session-id=session-2",
      "--disallowedTools",
      "Bash,Write",
      "--effort",
      "high",
      "--model",
      "fake",
    ]);
  });
});
