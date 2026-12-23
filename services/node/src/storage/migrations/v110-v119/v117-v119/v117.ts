import { migrationElevenSql } from "../../v009-v019/index.js";
import { migrationFiftySevenSql } from "../../v050-v059/index.js";
import { migrationSixtyOneSql } from "../../v060-v069/index.js";
import { migrationOneHundredThirteenSql } from "../v110-v113/index.js";

const tableNames = [
  "integration_authorization_plans",
  "integration_authorization_revisions",
  "integration_authorization_permits",
  "integration_authorization_permit_rollups",
  "integration_authorization_command_replays",
] as const;

/**
 * Each integration and the process owner kinds its permits launch (D-447),
 * frozen as text like the rest of a migration: one line per integration.
 */
const INTEGRATIONS = `claude-code: claude-code-session
codex: codex-probe codex-session
maia-agent: maia-agent-session
pi: pi-session`;

const integrations = INTEGRATIONS.split("\n").map((line) => {
  const [integration = "", ownerKinds = ""] = line.split(": ");
  return { integration, ownerKinds: ownerKinds.split(" ") };
});

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(", ");

const integrationCheck = `CHECK (integration IN (${quoted(integrations.map(({ integration }) => integration))}))`;

const ownerKindCheck = `CHECK (
${integrations
  .map(
    ({ integration, ownerKinds }) =>
      `    (integration = '${integration}' AND owner_kind IN (${quoted(ownerKinds)}))`,
  )
  .join(" OR\n")}
  )`;

const replayMethods = [
  ...integrations.flatMap(({ integration }) => [
    `integration.apply.${integration}`,
    `integration.plan.${integration}`,
    `integration.remove.${integration}`,
    `integration.remove.settle.${integration}`,
  ]),
  "integration.permit.dispatch",
  "integration.permit.issue",
  "integration.permit.settle",
  "integration.permit.start",
].toSorted();

const replaceExactly = (
  sql: string,
  edit: {
    readonly count: number;
    readonly replacement: string;
    readonly search: string;
  },
): string => {
  if (sql.split(edit.search).length - 1 !== edit.count) {
    throw new TypeError(`Migration 117 cannot find: ${edit.search}`);
  }
  return sql.replaceAll(edit.search, edit.replacement);
};

/**
 * The version-eleven text with every constraint later migrations changed:
 * the integrations and owner kinds (40, here), the 15-second permit window
 * (56) and the replay methods.
 */
const constraintEdits = [
  {
    count: 4,
    replacement: integrationCheck,
    search: "CHECK (integration = 'codex')",
  },
  {
    count: 1,
    replacement: "CHECK (target_adapter = integration)",
    search: "CHECK (target_adapter = 'codex')",
  },
  {
    count: 1,
    replacement: ownerKindCheck,
    search: "CHECK (owner_kind IN ('codex-probe', 'codex-session'))",
  },
  {
    count: 1,
    replacement:
      "CHECK (expires_at_ms > issued_at_ms AND expires_at_ms <= issued_at_ms + 15000)",
    search: "CHECK (expires_at_ms = issued_at_ms + 2000)",
  },
  {
    count: 1,
    replacement: `method IN (
${replayMethods.map((method) => `      '${method}'`).join(",\n")}
    )`,
    search: `method IN (
      'integration.apply.codex',
      'integration.permit.dispatch',
      'integration.permit.issue',
      'integration.permit.settle',
      'integration.permit.start',
      'integration.plan.codex',
      'integration.remove.codex',
      'integration.remove.settle.codex'
    )`,
  },
] as const;

const renameEdits = [
  {
    count: 1,
    replacement: "REFERENCES integration_authorization_plans_v117(plan_id)",
    search: "REFERENCES integration_authorization_plans(plan_id)",
  },
  {
    count: 3,
    replacement:
      "REFERENCES integration_authorization_revisions_v117(authorization_revision)",
    search:
      "REFERENCES integration_authorization_revisions(authorization_revision)",
  },
  ...tableNames.map((name) => ({
    count: 1,
    replacement: `CREATE TABLE ${name}_v117 (`,
    search: `CREATE TABLE ${name} (`,
  })),
] as const;

const statements = migrationElevenSql
  .trim()
  .split(/\n(?=CREATE )/u)
  .map((statement) => statement.trim());

const statementsOfKind = (prefix: RegExp): string =>
  statements.filter((statement) => prefix.test(statement)).join("\n\n");

const rebuiltTablesSql = [...constraintEdits, ...renameEdits].reduce(
  replaceExactly,
  statementsOfKind(/^CREATE TABLE /u),
);

/** The columns 57 and 61 added, in their order, so `SELECT *` copies each row. */
const addedColumnsSql =
  `${migrationFiftySevenSql}\n${migrationSixtyOneSql}`.replaceAll(
    /ALTER TABLE (integration_authorization_\w+)/gu,
    "ALTER TABLE $1_v117",
  );

const indexesSql = statementsOfKind(/^CREATE (?:UNIQUE )?INDEX /u);

const triggersSql = statementsOfKind(/^CREATE TRIGGER /u);

const triggerNames = [...triggersSql.matchAll(/^CREATE TRIGGER (\S+)$/gmu)].map(
  ([, name]) => name ?? "",
);

const copyRowsSql = tableNames
  .map((name) => `INSERT INTO ${name}_v117 SELECT * FROM ${name};`)
  .join("\n");

/** Children first, as in migration 40. */
const dropOldTablesSql = [...tableNames]
  .reverse()
  .map((name) => `DROP TABLE ${name};`)
  .join("\n");

const renameTablesSql = tableNames
  .map((name) => `ALTER TABLE ${name}_v117 RENAME TO ${name};`)
  .join("\n");

const sequencedTablesSql =
  "'integration_authorization_revisions', 'integration_authorization_permits'";

/**
 * Version 117 admits the two executors that run official Pi RPC, `maia-agent`
 * and `pi`, to the integration authorization tables (D-447): each gets its
 * own integration and one Session owner kind, like the vendor CLIs. The
 * tables are rebuilt from the frozen version-eleven text, with the columns
 * 57 and 61 added and the trigger 113 replaced, so they differ from
 * version 115 in the widened CHECK constraints alone.
 */
export const migrationOneHundredSeventeenSql = `
CREATE TABLE migration_one_hundred_seventeen_sequences (
  name TEXT PRIMARY KEY NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0)
) STRICT, WITHOUT ROWID;

INSERT INTO migration_one_hundred_seventeen_sequences(name, sequence)
SELECT name, seq FROM sqlite_sequence
WHERE name IN (${sequencedTablesSql});

${rebuiltTablesSql}

${addedColumnsSql}

${copyRowsSql}

${triggerNames.map((name) => `DROP TRIGGER ${name};`).join("\n")}

${dropOldTablesSql}

${renameTablesSql}

${indexesSql}

${triggersSql}

${migrationOneHundredThirteenSql}

DELETE FROM sqlite_sequence
WHERE name IN (${sequencedTablesSql});

INSERT INTO sqlite_sequence(name, seq)
SELECT name, sequence FROM migration_one_hundred_seventeen_sequences;

DROP TABLE migration_one_hundred_seventeen_sequences;
`;
