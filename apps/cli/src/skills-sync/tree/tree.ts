const skills = () => import("../index.js");

/** A skills set kept on each named Node: the CLI names every Node, and the SDK fans out to them. */
export const SKILLS_SYNC_TREE = {
  groups: [
    ["skills", "Skills on the Nodes."],
    [
      "skills sync",
      "One digest-pinned skills set per Workspace on named Nodes.",
    ],
  ],
  leaves: [
    [
      "skills sync show <node>... --workspace <workspace-key>",
      1,
      "skills.sync.show",
      "Show each named Node's pinned set and any local edit.",
      { remote: false, run: [skills, "runSkillsSyncShow"] },
    ],
    [
      "skills sync apply --set <set.json> (<node>... --workspace <workspace-key> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["skills.sync.preview", "skills.sync.confirm"],
      "Apply one set on each named Node, each writing its own receipt.",
      { kind: "two-phase", remote: false, run: [skills, "runSkillsSyncApply"] },
    ],
    [
      "skills sync rollback (<node>... --workspace <workspace-key> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["skills.sync.preview", "skills.sync.confirm"],
      "Return every named Node to the set it pinned before its current one.",
      {
        kind: "two-phase",
        remote: false,
        run: [skills, "runSkillsSyncRollback"],
      },
    ],
  ],
} as const;
