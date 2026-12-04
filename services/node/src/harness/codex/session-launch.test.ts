import { describe, expect, it } from "vitest";

import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  codexHostLaunch,
  codexInstructions,
  codexWorkerArguments,
} from "./session-launch.js";

const sandbox = { denials: [], reads: [] };
const grants = {
  cacheDirectory: "/state/cache",
  gitConfigFile: "/state/gitconfig",
  platform: "darwin",
} as const;
const developerInstructions = (argv: readonly string[]) =>
  argv.filter((value) => value.startsWith("developer_instructions="));

describe("Codex worker instructions", () => {
  it("joins the injected Skill's instructions, the Project's and the Agent's in that order, and omits absent ones", () => {
    expect(codexInstructions(["Skill.", "Project.", "Agent."])).toEqual({
      instructions: "Skill.\n\nProject.\n\nAgent.",
    });
    expect(codexInstructions([undefined, "Project.", undefined])).toEqual({
      instructions: "Project.",
    });
    expect(codexInstructions(["Skill.", "Agent."])).toEqual({
      instructions: "Skill.\n\nAgent.",
    });
    expect(codexInstructions([undefined, "Agent."])).toEqual({
      instructions: "Agent.",
    });
    expect(codexInstructions([undefined, undefined])).toEqual({});
  });

  it("gives a reading and a coding worker its instructions as developer instructions", () => {
    const instructions = "Review pull requests.";
    const expected = [`developer_instructions=${JSON.stringify(instructions)}`];
    expect(
      developerInstructions(
        codexWorkerArguments([], { access: "read", instructions, sandbox }),
      ),
    ).toEqual(expected);
    expect(
      developerInstructions(
        codexWorkerArguments([], {
          access: "write",
          asks: false,
          grants,
          instructions,
          sandbox,
        }),
      ),
    ).toEqual(expected);
    expect(
      developerInstructions(
        codexWorkerArguments([], { access: "read", sandbox }),
      ),
    ).toEqual([]);
  });

  it("keeps Codex's Skills list for a coding worker whose worktree holds synced Skills, and cuts it otherwise (D-234)", () => {
    const coding = { access: "write", asks: false, grants, sandbox } as const;
    const listed = codexWorkerArguments([], { ...coding, skillsListed: true });
    expect(listed).not.toContain("skills.include_instructions=false");
    expect(listed).toContain("skills.bundled.enabled=false");
    expect(listed).toContain("agents.enabled=false");
    expect(codexWorkerArguments([], coding)).toContain(
      "skills.include_instructions=false",
    );
    expect(codexWorkerArguments([], { access: "read", sandbox })).toContain(
      "skills.include_instructions=false",
    );
  });

  it("gives a host-authority app-server Maia's worker MCP server and its own Session credential, and none without them", () => {
    const activation = {
      commandId: "command_codex_host",
      executor: { connectionId: "connection_codex", kind: "codex-cli" },
      hostAuthority: {},
      sessionId: "session_codex_host",
      workingDirectory: "/home/user/checkout",
      workspaceId: "workspace_codex",
    } as ExecutorSessionActivationInput;
    const base = {
      ["HOME"]: "/home/user",
      ["MAIA_TOKEN"]: "operator",
      ["PATH"]: "/usr/bin",
    };
    const sessionCredential = {
      ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
      ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
    };
    const workerMcp = {
      args: ["-c", "exec maia mcp --worker"],
      command: "/bin/sh",
    };
    const launch = (extra: object) =>
      codexHostLaunch({
        activation,
        base,
        executable: "/usr/bin/codex",
        prefixArguments: [],
        ...extra,
      });
    const served = launch({ sessionCredential, workerMcp });
    expect(
      served.arguments_.filter((value) =>
        value.startsWith("mcp_servers.maia_worker="),
      ),
    ).toHaveLength(1);
    expect(served.environment).toEqual({
      ["HOME"]: "/home/user",
      ["PATH"]: "/usr/bin",
      ...sessionCredential,
    });
    const bare = launch({});
    expect(bare.arguments_.join(" ")).not.toContain("mcp_servers");
    expect(bare.environment).toEqual({
      ["HOME"]: "/home/user",
      ["PATH"]: "/usr/bin",
    });
  });

  it("gives a host-authority app-server the Project's instructions ahead of the Agent's as developer instructions", () => {
    const project =
      '<maia-project-instructions project="project_01" revision="2">\nRun the tests.\n</maia-project-instructions>';
    const base = {
      access: "read",
      commandId: "command_codex_host",
      executor: { connectionId: "connection_codex", kind: "codex-cli" },
      hostAuthority: {},
      nodePrivateRoot: "/state",
      request: { kind: "start" },
      sessionId: "session_codex_host",
      workingDirectory: "/home/user/checkout",
      workspaceId: "workspace_codex",
    } as ExecutorSessionActivationInput;
    const host = (activation: ExecutorSessionActivationInput) =>
      developerInstructions(
        codexHostLaunch({
          activation,
          base: {},
          executable: "/usr/bin/codex",
          prefixArguments: [],
        }).arguments_,
      );
    expect(
      host({
        ...base,
        executor: { ...base.executor, instruction: "Report only defects." },
        projectInstructions: project,
      }),
    ).toEqual([
      `developer_instructions=${JSON.stringify(`${project}\n\nReport only defects.`)}`,
    ]);
    expect(host({ ...base, projectInstructions: project })).toEqual([
      `developer_instructions=${JSON.stringify(project)}`,
    ]);
    expect(host(base)).toEqual([]);
  });
});
