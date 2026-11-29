import type { TreeFragment } from "../../command-tree/index.js";
import { NODE_UPDATE_TREE } from "../../node-update/tree/index.js";
import { PAIRING_TREE } from "../../pairing/tree/index.js";
import { REACH_TREE } from "../../reach/tree/index.js";

const remote = () => import("../index.js");
const status = () => import("../../status/index.js");

const bootstrap = () => import("../../team-workspace/index.js");

const nodeStatus = [status, "runNodeStatus"] as const;

/** This Node's status, admin page and first owner, and the remote Nodes it installs or registers over SSH. */
export const NODE_TREE: TreeFragment = {
  groups: [
    ["node", "This Node, and remote Nodes over SSH (--node <name>)."],
    ...PAIRING_TREE.groups,
    ...REACH_TREE.groups,
    ...NODE_UPDATE_TREE.groups,
  ],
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
      "node start",
      0,
      "node.status",
      "Start this machine's Node in the background, unless one runs.",
      {
        example: "maia node start",
        kind: "composite",
        remote: false,
        run: [remote, "runNodeStart"],
      },
    ],
    [
      "node restart [--dry-run | --confirm-stdin | --yes]",
      0,
      ["node.status", "session.list", "node.shutdown"],
      "Restart this machine's Node after a preview of the Sessions it cuts.",
      {
        example: "maia --json node restart --dry-run",
        kind: "composite",
        remote: false,
        run: [remote, "runNodeRestart"],
      },
    ],
    [
      "node monitor",
      0,
      "monitor.bootstrap.create",
      "Print a one-time loopback URL for the admin monitor.",
      { run: [status, "runNodeMonitor"] },
    ],
    [
      "node bootstrap --owner-name <display-name> --workspace-name <name> [--command-id <id>]",
      1,
      ["team-workspace.bootstrap.preview", "team-workspace.bootstrap.apply"],
      "Create the first owner of an empty Node after a terminal confirmation.",
      {
        example:
          'maia --profile work node bootstrap --owner-name Ada --workspace-name "Ada\'s Workspace"',
        kind: "composite",
        remote: false,
        run: [bootstrap, "runNodeBootstrap"],
      },
    ],
    [
      "node install <host> [--release <maia-node.release.json>] [--node-runtime <node>] [--name <name>] [--root <dir>] [--remote-profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["node.remote.install.preview", "node.remote.install.confirm"],
      "Install Maia Node on a remote host over SSH.",
      { kind: "two-phase", remote: false, run: [remote, "runNodeInstall"] },
    ],
    [
      "node register <host> [--launcher <path>] [--name <name>] [--remote-profile <name>] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["node.remote.register.preview", "node.remote.register.confirm"],
      "Register a Maia Node already running on a host.",
      { kind: "two-phase", remote: false, run: [remote, "runNodeRegister"] },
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
    ...PAIRING_TREE.leaves,
    ...REACH_TREE.leaves,
    ...NODE_UPDATE_TREE.leaves,
  ],
};
