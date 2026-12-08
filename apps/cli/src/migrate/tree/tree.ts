const migrate = () => import("../index.js");

/**
 * A set-up imported from one `maia.migration/v1` file. Every leaf sends the
 * plan's reads, `migration.plan.check`, `receipt.get` and `project.list`
 * among them, and an apply
 * also sends `project.register` and `workspace.list`; a leaf lists the
 * operations of its own availability, so a row names the candidate ones,
 * and the apply row names the ones it adds to the plan's. A plan with an
 * agent that names a model also reads `connection.list` and
 * `connection.models.list`.
 */
export const MIGRATE_TREE = {
  groups: [["migrate", "Import a set-up from one maia.migration/v1 file."]],
  leaves: [
    [
      "migrate plan --from <file> [--accountable <actor-id>]",
      1,
      [
        "migration.plan.check",
        "agents.list",
        "routine.list",
        "discovery.sessions.list",
        "node.remote.list",
      ],
      "Preview what a migration file would import; it writes nothing.",
      {
        example:
          "maia --json migrate plan --from migration.json --accountable <actor-id>",
        kind: "composite",
        run: [migrate, "runMigratePlan"],
      },
    ],
    [
      "migrate apply --from <file> [--digest <digest>] [--accountable <actor-id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      [
        "agents.change.preview",
        "agents.change.confirm",
        "routine.create.preview",
        "routine.create.confirm",
        "session.adopt.preview",
        "session.adopt.confirm",
        "node.remote.register.preview",
        "node.remote.register.confirm",
      ],
      "Import a migration file, each item through its own confirmation.",
      {
        example:
          "maia --json migrate apply --from migration.json --digest <digest>",
        kind: "composite",
        run: [migrate, "runMigrateApply"],
      },
    ],
    [
      "migrate verify --from <file>",
      1,
      [
        "migration.plan.check",
        "agents.list",
        "routine.list",
        "discovery.sessions.list",
        "node.remote.list",
      ],
      "Compare a migration file with what the Node holds; it writes nothing.",
      {
        example: "maia --json migrate verify --from migration.json",
        kind: "composite",
        run: [migrate, "runMigrateVerify"],
      },
    ],
  ],
} as const;
