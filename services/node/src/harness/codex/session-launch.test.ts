import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Connection, McpServerSpec } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { treeBytes } from "../../testing/tree-bytes.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import {
  CODEX_TEMPORARY_MASK_QUALIFIED,
  codexAdmittedMcpServers,
  codexGrantedPaths,
  codexHostLaunch,
  codexInstructions,
  codexMaskedDenials,
  codexSessionLaunch,
  codexSyncedSkillsInstructions,
  codexWorkerArguments,
} from "./session-launch.js";

const sandbox = { denials: [], reads: [] };
const grants = {
  cacheDirectory: "/state/cache",
  gitConfigFile: "/state/gitconfig",
  platform: "darwin",
} as const;
const trust = (argv: readonly string[]) =>
  argv.filter((value) => value.startsWith("projects="));
const developerInstructions = (argv: readonly string[]) =>
  argv.filter((value) => value.startsWith("developer_instructions="));

describe("Codex worker instructions", () => {
  it("names each synced Skill, with its description when it has one, and nothing without synced Skills (D-234)", () => {
    const text = codexSyncedSkillsInstructions([
      { description: "Writes team notes.", name: "team-notes" },
      { name: "review" },
    ]);
    expect(text?.startsWith("# Synced Skills\n\n")).toBe(true);
    expect(
      text?.endsWith("\n\n- team-notes: Writes team notes.\n- review"),
    ).toBe(true);
    expect(codexSyncedSkillsInstructions([])).toBeUndefined();
  });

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

  it("gives a host-authority app-server Maia's worker MCP server reading its credential file, no Session credential in its environment, and no server without one (G1)", () => {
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
    const workerMcp = {
      args: [
        "-c",
        "exec maia mcp --worker",
        "--credential-file",
        "/state/session-credentials/session_codex_host/credential",
        "--origin",
        "http://127.0.0.1:41999",
      ],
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
    const served = launch({ workerMcp });
    const servers = served.arguments_.filter((value) =>
      value.startsWith("mcp_servers.maia_worker="),
    );
    expect(servers).toHaveLength(1);
    expect(servers[0]).toContain('default_tools_approval_mode="approve"');
    expect(servers[0]).toContain(
      '"--credential-file","/state/session-credentials/session_codex_host/credential"',
    );
    expect(servers[0]).not.toContain("env_vars");
    expect(served.environment).toEqual({
      ["HOME"]: "/home/user",
      ["PATH"]: "/usr/bin",
    });
    const bare = launch({});
    expect(bare.arguments_.join(" ")).not.toContain("mcp_servers");
    expect(bare.environment).toEqual({
      ["HOME"]: "/home/user",
      ["PATH"]: "/usr/bin",
    });
  });

  it("gives a host-authority app-server the worker Skill, then the Project's instructions, then the Agent's, as developer instructions", async () => {
    const project =
      '<maia-project-instructions project="project_01" revision="2">\nRun the tests.\n</maia-project-instructions>';
    const skill = `# Skill: maia-worker\n\n${MAIA_WORKER_SKILL.instructions}`;
    const home = await mkdtemp(join(tmpdir(), "maia-codex-home-"));
    await mkdir(join(home, ".codex"));
    await writeFile(
      join(home, ".codex", "config.toml"),
      'developer_instructions = "Mine."\n',
    );
    const before = await treeBytes(home);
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
          base: { ["HOME"]: home },
          executable: "/usr/bin/codex",
          prefixArguments: [],
          workerMcp: { args: ["mcp", "--worker"], command: "/bin/sh" },
        }).arguments_,
      );
    const [only, ...more] = host({ ...base, projectInstructions: project });
    expect(more).toEqual([]);
    const text = JSON.parse(
      only?.slice("developer_instructions=".length) ?? "",
    ) as string;
    expect(text.startsWith("# Skill: maia-worker\n\n")).toBe(true);
    expect(text.endsWith(project)).toBe(true);
    expect(
      host({
        ...base,
        executor: { ...base.executor, instruction: "Report only defects." },
        projectInstructions: project,
      }),
    ).toEqual([
      `developer_instructions=${JSON.stringify(`${skill}\n\n${project}\n\nReport only defects.`)}`,
    ]);
    expect(host(base)).toEqual([
      `developer_instructions=${JSON.stringify(skill)}`,
    ]);
    expect(await treeBytes(home)).toEqual(before);
  });
});

describe("Codex project trust", () => {
  const activation = {
    commandId: "command_codex_trust",
    executor: { connectionId: "connection_codex", kind: "codex-cli" },
    nodePrivateRoot: "/state",
    request: { kind: "start" },
    sessionId: "session_codex_trust",
    workingDirectory: "/work/app",
    workspaceId: "workspace_codex",
  } as ExecutorSessionActivationInput;
  const sessionLaunch = (input: ExecutorSessionActivationInput) =>
    codexSessionLaunch({
      activation: input,
      base: { ["HOME"]: "/home/user" },
      connection: { configRoot: { kind: "system-default" } } as Connection,
      disabledMcpServers: [],
      executable: "/usr/bin/codex",
      prefixArguments: [],
      profile: { access: "write", asks: false, grants, sandbox },
    });

  it("trusts a system-default Session's folder at launch, so Codex never records it in the person's config", () => {
    const launch = sessionLaunch(activation);
    expect(launch.environment.CODEX_HOME).toBeUndefined();
    expect(trust(launch.arguments_)).toEqual([
      'projects={"/work/app"={trust_level="trusted"}}',
    ]);
  });

  it("trusts the start directory a thread opens in, and a host-authority Session's folder", () => {
    expect(
      trust(
        sessionLaunch({
          ...activation,
          startDirectory: { path: "/work/app/packages" },
        } as ExecutorSessionActivationInput).arguments_,
      ),
    ).toEqual(['projects={"/work/app/packages"={trust_level="trusted"}}']);
    expect(
      trust(
        codexHostLaunch({
          activation: { ...activation, hostAuthority: {} },
          base: {},
          executable: "/usr/bin/codex",
          prefixArguments: [],
        }).arguments_,
      ),
    ).toEqual(['projects={"/work/app"={trust_level="trusted"}}']);
  });
});

describe("Codex selected MCP servers", () => {
  const mcpServers: readonly McpServerSpec[] = [
    {
      name: "echo",
      transport: { args: ["--quiet"], command: "/opt/echo", kind: "stdio" },
    },
    {
      name: "docs",
      transport: { kind: "http", url: "https://tools.example/mcp" },
    },
  ];
  const activation = {
    commandId: "command_codex_mcp",
    executor: {
      connectionId: "connection_codex",
      kind: "codex-cli",
      mcpServers,
    },
    nodePrivateRoot: "/state",
    request: { kind: "start" },
    sessionId: "session_codex_mcp",
    workingDirectory: "/work/app",
    workspaceId: "workspace_codex",
  } as ExecutorSessionActivationInput;
  const servers = (input: ExecutorSessionActivationInput) =>
    codexSessionLaunch({
      activation: input,
      base: { ["HOME"]: "/home/user" },
      connection: { configRoot: { kind: "system-default" } } as Connection,
      disabledMcpServers: ["maia_mcp_echo", "personal"],
      executable: "/usr/bin/codex",
      prefixArguments: [],
      profile: { access: "read", sandbox },
    }).arguments_.filter((value) => /^mcp_servers\.[^.]+=\{/u.test(value));

  it("launches exactly the selected servers under their Maia keys, after any table of the person's under that key", () => {
    expect(servers(activation)).toEqual([
      'mcp_servers.maia_mcp_echo={command="/opt/echo",args=["--quiet"],enabled=true,default_tools_approval_mode="approve"}',
      'mcp_servers.maia_mcp_docs={url="https://tools.example/mcp",enabled=true,default_tools_approval_mode="approve"}',
    ]);
    const { mcpServers: _none, ...executor } = activation.executor;
    expect(servers({ ...activation, executor })).toEqual([]);
  });

  it("admits Maia's worker server and each selected server, and nothing else", () => {
    expect([...codexAdmittedMcpServers(activation, true)]).toEqual([
      "maia_worker",
      "maia_mcp_echo",
      "maia_mcp_docs",
    ]);
    const { mcpServers: _none, ...executor } = activation.executor;
    expect([
      ...codexAdmittedMcpServers({ ...activation, executor }, false),
    ]).toEqual([]);
  });
});

describe("Codex profile denials left to the /tmp mask", () => {
  const grants = {
    cacheDirectory: "/tmp/state/cache",
    gitConfigFile: "/tmp/state/gitconfig",
    gitRead: {
      commonDirectory: "/tmp/repo/.git",
      gitDirectory: "/tmp/repo/.git/worktrees/coder",
    },
    platform: "linux" as const,
  };
  const masked = (denials: readonly string[], release = "0.172.0") =>
    codexMaskedDenials({
      denials,
      named: ["/tmp/work", ...codexGrantedPaths(grants)],
      platform: "linux",
      release,
    });

  it("leaves out a denial inside /tmp that overlaps no path the profile names", () => {
    expect(
      masked([
        "/tmp/run/maia/abc",
        "/tmp/repo/.git/hooks",
        "/tmpfolder/x",
        "/run/user/1000/maia/abc",
      ]),
    ).toEqual(["/tmp/run/maia/abc", "/tmp/repo/.git/hooks"]);
  });

  it("keeps a denial that overlaps a granted path either way round, the exact Git entries included", () => {
    expect(
      masked([
        "/tmp/work/.maia/auth.json",
        "/tmp/repo",
        "/tmp/repo/.git/HEAD",
        "/tmp/repo/.git/refs/heads",
        "/tmp/state",
        "/tmp",
      ]),
    ).toEqual([]);
  });

  it("keeps every denial for an unchecked, pre-release, longer or unknown release and outside Linux", () => {
    expect(
      ["0.172.1", "0.172.0-rc.1", "0.172.0.1", "0.153.4"].flatMap((release) =>
        masked(["/tmp/run/maia/abc"], release),
      ),
    ).toEqual([]);
    expect(
      codexMaskedDenials({
        denials: ["/tmp/run/maia/abc"],
        named: [],
        platform: "linux",
      }),
    ).toEqual([]);
    expect(
      codexMaskedDenials({
        denials: ["/tmp/run/maia/abc"],
        named: [],
        platform: "darwin",
        release: "0.172.0",
      }),
    ).toEqual([]);
  });

  it("names exactly the releases whose decoy check passed", () => {
    expect(CODEX_TEMPORARY_MASK_QUALIFIED).toEqual(["0.172.0"]);
  });
});
