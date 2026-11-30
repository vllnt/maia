const migrate = () => import("../index.js");

/**
 * A set-up imported from one `maia.migration/v1` file. The plan also reads
 * `receipt.get` and `project.list`; a leaf lists the operations of its own
 * availability, so the row names the candidate ones.
 */
export const MIGRATE_TREE = {
  groups: [["migrate", "Import a set-up from one maia.migration/v1 file."]],
  leaves: [
    [
      "migrate plan --from <file>",
      1,
      [
        "agents.list",
        "routine.list",
        "discovery.sessions.list",
        "node.remote.list",
      ],
      "Preview what a migration file would import; it writes nothing.",
      {
        example: "maia --json migrate plan --from migration.json",
        kind: "composite",
        run: [migrate, "runMigratePlan"],
      },
    ],
  ],
} as const;
