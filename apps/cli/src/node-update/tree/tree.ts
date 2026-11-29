const update = () => import("../index.js");

/** The updater on the Node's machine. These `node update` rows join `NODE_TREE`, which owns the `node` root command. */
export const NODE_UPDATE_TREE = {
  groups: [
    ["node update", "The updater on the Node's machine."],
    ["node update policy", "What the updater does with a release it finds."],
  ],
  leaves: [
    [
      "node update show",
      1,
      "node.update.show",
      "Show whether updates are paused and each Node's update state.",
      { run: [update, "runNodeUpdateShow"] },
    ],
    [
      "node update check",
      1,
      "node.update.check",
      "Show the running version, the last release found and the update policy.",
      { run: [update, "runNodeUpdateCheck"] },
    ],
    [
      "node update status",
      1,
      "node.update.status",
      "Show whether an update can restart the Node now and what blocks it.",
      { run: [update, "runNodeUpdateStatus"] },
    ],
    [
      "node update policy show",
      1,
      "node.update.policy.get",
      "Show whether the updater installs a release it finds by itself.",
      { run: [update, "runNodeUpdatePolicyShow"] },
    ],
    [
      "node update policy set <automatic|notify|manual> [--expected-revision <revision>] [--command-id <id>]",
      1,
      "node.update.policy.set",
      "Choose what the updater does with a release it finds.",
      { run: [update, "runNodeUpdatePolicySet"] },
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
    [
      "node update apply (<node> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.update.apply.preview", "node.update.apply.confirm"],
      "Install the release the updater found on a Node at the next run.",
      { kind: "two-phase", run: [update, "runNodeUpdateApply"] },
    ],
  ],
} as const;
