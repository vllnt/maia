import type { GroupRow, LeafRow } from "./row.js";

/** The local fragment of the command tree: group summaries and leaves. */

export const LOCAL_GROUPS: readonly GroupRow[] = [
  ["agent extension", "Agent extensions."],
  ["presentation", "Read-only view specifications."],
  ["import", "Find sessions to adopt."],
];

export const LOCAL_LEAVES: readonly LeafRow[] = [
  [
    "help [<command>...]",
    0,
    "",
    "Show help for the CLI or one command.",
    { example: "maia --json help session create", kind: "local" },
  ],
  ["version", 0, "", "Show the CLI version.", { kind: "local" }],
  [
    "agent [--continue] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] [prompt]",
    0,
    "",
    "Run Maia's coding agent interactively.",
    { kind: "local" },
  ],
  [
    "agent --print [--no-session] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] <prompt>",
    0,
    "",
    "Print one answer from Maia's coding agent.",
    { kind: "local" },
  ],
  [
    "agent --json-events [--no-session] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] <prompt>",
    0,
    "",
    "Stream one answer as JSON events.",
    { kind: "local" },
  ],
  [
    "agent extension digest <path>",
    0,
    "",
    "Print an agent extension's digest.",
    { kind: "local" },
  ],
  [
    "recovery",
    0,
    "",
    "Check this Maia installation without a model.",
    { kind: "local" },
  ],
  [
    "presentation catalog",
    1,
    "presentation.catalog.show",
    "Show the presentation view catalog.",
  ],
  [
    "presentation directory --input-stdin",
    1,
    "presentation.workspace-directory.show",
    "Show the Workspace directory view.",
  ],
  [
    "presentation projects --input-stdin",
    1,
    "presentation.project-list.show",
    "Show the Project list view.",
  ],
  [
    "presentation sessions --input-stdin",
    1,
    "presentation.session-list.show",
    "Show the Session list view.",
  ],
  [
    "mcp [--worker]",
    1,
    "",
    "Serve coordinator or worker tools over MCP stdio.",
    { kind: "local" },
  ],
  [
    "import scan [--source claude,codex] [--since <days>d] [--root <path>] [--include-content] [--limit <1..100>] [--cursor <cursor>]",
    1,
    "discovery.sessions.list",
    "Find Claude Code and Codex sessions to adopt.",
    { example: "maia --json import scan --source codex --since 7d" },
  ],
];
