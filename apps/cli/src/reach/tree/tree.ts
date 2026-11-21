const reach = () => import("../index.js");

/** Whether the Node listens beyond loopback, on one private address the operator names. These `node reach` rows join `NODE_TREE`, which owns the `node` root command. */
export const REACH_TREE = {
  groups: [["node reach", "The private address the Node also listens on."]],
  leaves: [
    [
      "node reach show",
      1,
      "node.reach.show",
      "Show whether the Node listens beyond loopback.",
      { run: [reach, "runReachShow"] },
    ],
    [
      "node reach enable (<address:port> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.reach.preview", "node.reach.confirm"],
      "Listen on one private IPv4 address after a preview.",
      { kind: "two-phase", run: [reach, "runReachEnable"] },
    ],
    [
      "node reach disable ([--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.reach.preview", "node.reach.confirm"],
      "Stop listening beyond loopback after a preview.",
      { kind: "two-phase", run: [reach, "runReachDisable"] },
    ],
  ],
} as const;
