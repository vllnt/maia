import type { GroupRow, LeafRow } from "./row.js";

/** The connection fragment of the command tree: group summaries and leaves. */

export const CONNECTION_GROUPS: readonly GroupRow[] = [
  ["connection", "Worker account Connections."],
  ["integration", "Approve vendor executables."],
  ["integration codex", "The Codex integration."],
  ["integration claude-code", "The Claude Code integration."],
  ["provider", "Model-provider pools."],
];

export const CONNECTION_LEAVES: readonly LeafRow[] = [
  ["provider list", 1, "provider.pool.list", "List model-provider pools."],
  [
    "connection create --name <name> --executor <codex-cli|claude-code> --root <maia-managed|system-default> [--max-sessions <1..16>] [--command-id <id>]",
    1,
    "connection.create",
    "Create a worker account Connection.",
  ],
  [
    "connection list [--limit <1..100>] [--after <cursor>]",
    1,
    "connection.list",
    "List Connections.",
  ],
  [
    "connection show <connection-id>",
    1,
    "connection.show",
    "Show one Connection.",
  ],
  [
    "connection login <connection-id> [--device-code]",
    1,
    "connection.show",
    "Sign a Connection in with the vendor's own login.",
    { kind: "composite" },
  ],
  [
    "connection enable <connection-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "connection.state.set",
    "Enable a Connection.",
    { kind: "discriminant" },
  ],
  [
    "connection disable <connection-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "connection.state.set",
    "Disable a Connection.",
    { kind: "discriminant" },
  ],
  [
    "connection limit <connection-id> --max-sessions <1..16> --expected-revision <revision> [--command-id <id>]",
    1,
    "connection.capacity.set",
    "Set a Connection's Session limit.",
  ],
  [
    "connection usage <connection-id> [--refresh]",
    1,
    "connection.usage.show",
    "Show a Connection's usage.",
  ],
  [
    "connection models <connection-id>",
    1,
    "connection.models.list",
    "List the models a Connection offers.",
  ],
  [
    "connection signin <connection-id> [--device-code] [--command-id <id>]",
    1,
    "connection.login.start",
    "Start a Node-side sign-in for a Connection.",
  ],
  [
    "connection detect",
    1,
    "connection.detect",
    "Detect the installed vendor CLIs.",
    { example: "maia --json connection detect" },
  ],
  [
    "integration codex plan",
    1,
    "integration.plan.codex",
    "Plan approving the Codex executable.",
  ],
  [
    "integration codex status",
    1,
    "integration.status.codex",
    "Show the Codex integration status.",
  ],
  [
    "integration codex apply <plan-id> [--command-id <id>]",
    1,
    "integration.apply.codex",
    "Approve the Codex executable with a plan.",
  ],
  [
    "integration codex remove [--command-id <id>]",
    1,
    "integration.remove.codex",
    "Remove the Codex integration.",
  ],
  [
    "integration claude-code plan",
    1,
    "integration.plan.claude-code",
    "Plan approving the Claude Code executable.",
  ],
  [
    "integration claude-code status",
    1,
    "integration.status.claude-code",
    "Show the Claude Code integration status.",
  ],
  [
    "integration claude-code apply <plan-id> [--command-id <id>]",
    1,
    "integration.apply.claude-code",
    "Approve the Claude Code executable with a plan.",
  ],
  [
    "integration claude-code remove [--command-id <id>]",
    1,
    "integration.remove.claude-code",
    "Remove the Claude Code integration.",
  ],
  [
    "login gateway --name <name> --base-url <url> --api-key-stdin [--max-sessions <1..16>] [--command-id <id>]",
    1,
    "connection.gateway.create",
    "Add an AI gateway Connection with its API key.",
  ],
  [
    "login",
    1,
    "",
    "List worker accounts and model providers.",
    { kind: "composite" },
  ],
  [
    "login <claude|codex> [--name <name>] [--device-code] [--max-sessions <1..16>]",
    1,
    "",
    "Add or re-sign a Claude Code or Codex account.",
    {
      example: "maia login codex --name codex-2 --device-code",
      kind: "composite",
    },
  ],
  [
    "login <model-provider> [--api-key-stdin]",
    1,
    "",
    "Sign in a model provider for Maia's agent.",
    { kind: "composite" },
  ],
  [
    "setup [--max-sessions <1..16>] [--yes] [--command-id <id>]",
    1,
    ["connection.system.preview", "connection.system.confirm"],
    "Use the installed vendor CLIs as system-default accounts.",
    { example: "maia setup --max-sessions 4", kind: "two-phase" },
  ],
];
