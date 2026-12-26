import type { TreeFragment } from "../row/index.js";

const local = () => import("./commands.js");
const doctor = () => import("../../status/index.js");
const mcp = () => import("../../mcp/index.js");
const mcpServers = () => import("../../mcp-servers/index.js");
const presentation = () => import("../../presentation/index.js");
const dashboard = () => import("../../dashboard/index.js");

const agent = [local, "runAgent"] as const;

/** The local fragment: commands of this machine and views that change nothing. */
export const LOCAL_TREE: TreeFragment = {
  groups: [
    ["agent skill", "Pinned project Skills."],
    [
      "agent extension",
      "Deprecated Skill digest spelling; kept for one canary.",
    ],
    ["presentation", "Read-only view specifications."],
    ["presentation catalog", "The presentation view catalog."],
    ["presentation workspace-directory", "The Workspace directory view."],
    ["presentation project-list", "The Project list view."],
    ["presentation session-list", "The Session list view."],
    [
      "mcp server",
      "MCP servers registered on the Node for Sessions to select.",
    ],
  ],
  leaves: [
    [
      "help [<command>...]",
      0,
      "",
      "Show help for the CLI or one command.",
      {
        example: "maia --json help session create",
        kind: "local",
        run: [local, "runHelp"],
      },
    ],
    [
      "version",
      0,
      "",
      "Show the CLI version, protocol and commit.",
      {
        example: "maia --json version",
        kind: "local",
        run: [local, "runVersion"],
      },
    ],
    [
      "completion <bash|zsh|fish>",
      0,
      "",
      "Print a shell completion script.",
      {
        example: "maia completion zsh",
        json: false,
        kind: "local",
        run: [local, "runCompletion"],
      },
    ],
    [
      "doctor [--smoke --project <id> --harness <executor-id> [--timeout <duration>]]",
      0,
      "",
      "Check the install, Node and accounts; --smoke runs a throwaway Session.",
      {
        example:
          "maia doctor --smoke --project <id> --harness codex-cli --timeout 2m",
        kind: "local",
        node: true,
        run: [doctor, "runDoctor"],
      },
    ],
    [
      "agent [--continue] [-e|--extension <path>] [--no-extensions] [--model <provider/model>] [--effort <level>] [extension flags] [--] [prompt]",
      0,
      "",
      "Run Maia's coding agent interactively.",
      { json: false, kind: "local", run: agent },
    ],
    [
      "agent --print [--no-session] [-e|--extension <path>] [--no-extensions] [--model <provider/model>] [--effort <level>] [extension flags] [--] <prompt>",
      0,
      "",
      "Print one answer from Maia's coding agent.",
      { kind: "local", run: agent },
    ],
    [
      "agent --json-events [--no-session] [-e|--extension <path>] [--no-extensions] [--model <provider/model>] [--effort <level>] [extension flags] [--] <prompt>",
      0,
      "",
      "Stream one answer as JSON events.",
      { kind: "local", run: agent },
    ],
    [
      "agent skill digest <path>",
      0,
      "",
      "Print a Skill's digest for pinning.",
      {
        json: false,
        kind: "local",
        run: [local, "runAgentSkillDigest"],
      },
    ],
    // SEC-2c: remove this alias after one canary.
    [
      "agent extension digest <path>",
      0,
      "",
      "Deprecated Skill digest alias; kept for one canary.",
      {
        json: false,
        kind: "local",
        run: [local, "runAgentSkillDigest"],
      },
    ],
    [
      "presentation catalog show",
      1,
      "presentation.catalog.show",
      "Show the presentation view catalog.",
      { run: [presentation, "runCatalogShow"] },
    ],
    [
      "presentation workspace-directory show --input-stdin",
      1,
      "presentation.workspace-directory.show",
      "Show the Workspace directory view.",
      { run: [presentation, "runWorkspaceDirectoryShow"] },
    ],
    [
      "presentation project-list show --input-stdin",
      1,
      "presentation.project-list.show",
      "Show the Project list view.",
      { run: [presentation, "runProjectListShow"] },
    ],
    [
      "presentation session-list show --input-stdin",
      1,
      "presentation.session-list.show",
      "Show the Session list view.",
      { run: [presentation, "runSessionListShow"] },
    ],
    [
      "mcp [--worker [--credential-file <path> --origin <url>]]",
      1,
      "",
      "Serve coordinator or worker tools over MCP stdio.",
      { kind: "local", node: true, run: [mcp, "runMcpCommand"] },
    ],
    [
      "mcp server list",
      1,
      "mcp.servers.list",
      "List the Node's MCP servers.",
      { run: [mcpServers, "runMcpServerList"] },
    ],
    [
      "mcp server add (<name> (--command <absolute-path> [--arg <argument>]... | --url <url>) [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      "Register an MCP server after a preview.",
      { kind: "two-phase", run: [mcpServers, "runMcpServerAdd"] },
    ],
    [
      "mcp server remove (<name> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      "Remove an MCP server after a preview.",
      { kind: "two-phase", run: [mcpServers, "runMcpServerRemove"] },
    ],
    [
      "dashboard [--plain]",
      1,
      "",
      "Open the terminal dashboard; --plain prints its text once.",
      {
        example: "maia dashboard --plain",
        kind: "composite",
        run: [dashboard, "runDashboard"],
      },
    ],
  ],
};
