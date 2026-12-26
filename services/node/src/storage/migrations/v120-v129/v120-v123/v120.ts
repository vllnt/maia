import { migrationOneHundredSeventeenSql } from "../../v110-v119/index.js";

/**
 * The integrations version 120 admits and the one Session owner kind each
 * launches, frozen as text like the rest of a migration.
 */
const ADMITTED = `antigravity: antigravity-session
grok-cli: grok-cli-session`;

const admitted = ADMITTED.split("\n").map((line) => {
  const [integration = "", ownerKind = ""] = line.split(": ");
  return { integration, ownerKind };
});

const VERBS = ["apply", "plan", "remove", "remove.settle"] as const;

const replaceExactly = (
  sql: string,
  edit: {
    readonly count: number;
    readonly replacement: string;
    readonly search: string;
  },
): string => {
  if (sql.split(edit.search).length - 1 !== edit.count) {
    throw new TypeError(`Migration 120 cannot find: ${edit.search}`);
  }
  return sql.replaceAll(edit.search, edit.replacement);
};

const integrationList = "'claude-code', 'codex', 'maia-agent', 'pi'";

/** Version 117's text, with its own table and sequence names moved to 120. */
const renameEdits = [
  { count: 22, replacement: "_v120", search: "_v117" },
  {
    count: 4,
    replacement: "migration_one_hundred_twenty_sequences",
    search: "migration_one_hundred_seventeen_sequences",
  },
] as const;

const constraintEdits = [
  {
    count: 4,
    replacement: `CHECK (integration IN (${integrationList}, ${admitted
      .map(({ integration }) => `'${integration}'`)
      .join(", ")}))`,
    search: `CHECK (integration IN (${integrationList}))`,
  },
  {
    count: 1,
    replacement: [
      "(integration = 'pi' AND owner_kind IN ('pi-session'))",
      ...admitted.map(
        ({ integration, ownerKind }) =>
          `(integration = '${integration}' AND owner_kind IN ('${ownerKind}'))`,
      ),
    ].join(" OR\n    "),
    search: "(integration = 'pi' AND owner_kind IN ('pi-session'))",
  },
  {
    count: 1,
    replacement: [
      "'integration.remove.settle.pi'",
      ...admitted.flatMap(({ integration }) =>
        VERBS.map((verb) => `'integration.${verb}.${integration}'`),
      ),
    ].join(",\n      "),
    search: "'integration.remove.settle.pi'",
  },
] as const;

/**
 * Version 120 admits the first ACP agents, `antigravity` and `grok-cli`, to
 * the integration authorization tables (H4): each gets its own integration,
 * one Session owner kind and its replay methods. It rebuilds the tables as
 * version 117 did, from the same frozen text, so they differ from version
 * 119 in the widened CHECK constraints alone.
 */
export const migrationOneHundredTwentySql = [
  ...renameEdits,
  ...constraintEdits,
].reduce(replaceExactly, migrationOneHundredSeventeenSql);
