import type { GroupRow, LeafRow } from "./row.js";

/** The node fragment of the command tree: group summaries and leaves. */

export const NODE_GROUPS: readonly GroupRow[] = [
  ["node", "Remote Nodes over SSH (--node <name>)."],
];

export const NODE_LEAVES: readonly LeafRow[] = [
  [
    "status",
    0,
    "node.status",
    "Show whether the Node is ready.",
    { example: "maia status" },
  ],
  [
    "monitor",
    0,
    "monitor.bootstrap.create",
    "Print a one-time loopback URL for the admin monitor.",
  ],
  [
    "node add <host> --release <maia-node.release.json> --node-runtime <node> [--name <name>] [--root <dir>] [--profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--yes] [--command-id <id>]",
    1,
    ["node.remote.install.preview", "node.remote.install.confirm"],
    "Install Maia Node on a remote host over SSH.",
    { kind: "two-phase" },
  ],
  ["node list [--all]", 1, "node.remote.list", "List registered remote Nodes."],
  [
    "node remove <name> [--purge] [--yes] [--command-id <id>]",
    1,
    ["node.remote.remove.preview", "node.remote.remove.confirm"],
    "Remove a registered remote Node.",
    { kind: "two-phase" },
  ],
];
