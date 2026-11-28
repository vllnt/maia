import type { TreeFragment } from "./row.js";

const local = () => import("./commands.js");
const doctor = () => import("../status/index.js");
const mcp = () => import("../mcp/index.js");
const presentation = () => import("../presentation/index.js");
const dashboard = () => import("../dashboard/index.js");

const agent = [local, "runAgent"] as const;

/** The local fragment: commands of this machine and views that change nothing. */
export const LOCAL_TREE: TreeFragment = {
  groups: [
    ["agent extension", "Agent extensions."],
    ["presentation", "Read-only view specifications."],
    ["presentation catalog", "The presentation view catalog."],
    ["presentation workspace-directory", "The Workspace directory view."],
    ["presentation project-list", "The Project list view."],
    ["presentation session-list", "The Session list view."],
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
      "doctor",
      0,
      "",
      "Check this installation, the Node and accounts; name each fix.",
      {
        example: "maia doctor",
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
      "agent extension digest <path>",
      0,
      "",
      "Print an agent extension's digest.",
      {
        json: false,
        kind: "local",
        run: [local, "runAgentExtensionDigest"],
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
      "mcp [--worker]",
      1,
      "",
      "Serve coordinator or worker tools over MCP stdio.",
      { kind: "local", node: true, run: [mcp, "runMcpCommand"] },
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
