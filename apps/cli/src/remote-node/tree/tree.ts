import type { TreeFragment } from "../../command-tree/index.js";

const remote = () => import("../index.js");
const status = () => import("../../status/index.js");

const nodeStatus = [status, "runNodeStatus"] as const;

/** This Node's status and admin page, and the remote Nodes it installs over SSH. */
export const NODE_TREE: TreeFragment = {
  groups: [["node", "This Node, and remote Nodes over SSH (--node <name>)."]],
  leaves: [
    [
      "status",
      0,
      "node.status",
      "Show whether the Node is ready (maia node status).",
      { example: "maia status", kind: "shortcut", run: nodeStatus },
    ],
    [
      "node status",
      0,
      "node.status",
      "Show whether the Node is ready.",
      { example: "maia --json node status", run: nodeStatus },
    ],
    [
      "node monitor",
      0,
      "monitor.bootstrap.create",
      "Print a one-time loopback URL for the admin monitor.",
      { run: [status, "runNodeMonitor"] },
    ],
    [
      "node install <host> --release <maia-node.release.json> --node-runtime <node> [--name <name>] [--root <dir>] [--remote-profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["node.remote.install.preview", "node.remote.install.confirm"],
      "Install Maia Node on a remote host over SSH.",
      { kind: "two-phase", remote: false, run: [remote, "runNodeInstall"] },
    ],
    [
      "node list [--all]",
      1,
      "node.remote.list",
      "List registered remote Nodes.",
      { remote: false, run: [remote, "runNodeList"] },
    ],
    [
      "node remove <node> [--purge] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["node.remote.remove.preview", "node.remote.remove.confirm"],
      "Remove a registered remote Node.",
      { kind: "two-phase", remote: false, run: [remote, "runNodeRemove"] },
    ],
  ],
};
