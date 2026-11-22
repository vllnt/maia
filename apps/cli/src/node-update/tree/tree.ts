const update = () => import("../index.js");

/** The updater on the Node's machine. These `node update` rows join `NODE_TREE`, which owns the `node` root command. */
export const NODE_UPDATE_TREE = {
  groups: [["node update", "The updater on the Node's machine."]],
  leaves: [
    [
      "node update show",
      1,
      "node.update.show",
      "Show whether updates are paused and each Node's update state.",
      { run: [update, "runNodeUpdateShow"] },
    ],
    [
      "node update pause [--reason <text>] [--command-id <id>]",
      1,
      "node.update.pause",
      "Pause updates: no update starts until resume.",
      { run: [update, "runNodeUpdatePause"] },
    ],
    [
      "node update resume [--command-id <id>]",
      1,
      "node.update.resume",
      "Let updates run again.",
      { run: [update, "runNodeUpdateResume"] },
    ],
    [
      "node update rollback (<node> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.update.rollback.preview", "node.update.rollback.confirm"],
      "Roll a Node back to its last good release at the next update run.",
      { kind: "two-phase", run: [update, "runNodeUpdateRollback"] },
    ],
  ],
} as const;
