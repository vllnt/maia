import { migrationElevenSql } from "../../v009-v019/index.js";

const tableNames = [
  "integration_authorization_plans",
  "integration_authorization_revisions",
  "integration_authorization_permits",
  "integration_authorization_permit_rollups",
  "integration_authorization_command_replays",
] as const;

const replaceExactly = (
  sql: string,
  edit: {
    readonly count: number;
    readonly replacement: string;
    readonly search: string;
  },
): string => {
  if (sql.split(edit.search).length - 1 !== edit.count) {
    throw new TypeError(`Migration 40 cannot find: ${edit.search}`);
  }
  return sql.replaceAll(edit.search, edit.replacement);
};

const replayMethods = [
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.permit.dispatch",
  "integration.permit.issue",
  "integration.permit.settle",
  "integration.permit.start",
  "integration.plan.claude-code",
  "integration.plan.codex",
  "integration.remove.claude-code",
  "integration.remove.codex",
  "integration.remove.settle.claude-code",
  "integration.remove.settle.codex",
] as const;

const constraintEdits = [
  {
    count: 4,
    replacement: "CHECK (integration IN ('claude-code', 'codex'))",
    search: "CHECK (integration = 'codex')",
  },
  {
    count: 1,
    replacement: "CHECK (target_adapter = integration)",
    search: "CHECK (target_adapter = 'codex')",
  },
  {
    count: 1,
    replacement: `CHECK (
    (integration = 'codex' AND owner_kind IN ('codex-probe', 'codex-session')) OR
    (integration = 'claude-code' AND owner_kind = 'claude-code-session')
  )`,
    search: "CHECK (owner_kind IN ('codex-probe', 'codex-session'))",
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
    replacement: "REFERENCES integration_authorization_plans_v40(plan_id)",
    search: "REFERENCES integration_authorization_plans(plan_id)",
  },
  {
    count: 3,
    replacement:
      "REFERENCES integration_authorization_revisions_v40(authorization_revision)",
    search:
      "REFERENCES integration_authorization_revisions(authorization_revision)",
  },
  ...tableNames.map((name) => ({
    count: 1,
    replacement: `CREATE TABLE ${name}_v40 (`,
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

const indexesSql = statementsOfKind(/^CREATE (?:UNIQUE )?INDEX /u);

const triggersSql = statementsOfKind(/^CREATE TRIGGER /u);

const triggerNames = [...triggersSql.matchAll(/^CREATE TRIGGER (\S+)$/gmu)].map(
  ([, name]) => name,
);

const copyRowsSql = tableNames
  .map((name) => `INSERT INTO ${name}_v40 SELECT * FROM ${name};`)
  .join("\n");

/**
 * Children first: each parent table loses its referencing rows before the
 * implicit foreign-key delete of DROP TABLE runs.
 */
const dropOldTablesSql = [...tableNames]
  .reverse()
  .map((name) => `DROP TABLE ${name};`)
  .join("\n");

const renameTablesSql = tableNames
  .map((name) => `ALTER TABLE ${name}_v40 RENAME TO ${name};`)
  .join("\n");

const sequencedTablesSql =
  "'integration_authorization_revisions', 'integration_authorization_permits'";

/**
 * Version 40 lets a second vendor, Claude Code, share the version-eleven
 * integration authorization tables. The table DDL derives from the frozen
 * version-eleven text so the rebuilt tables differ in the intended CHECK
 * constraints alone.
 */
export const migrationFortySql = `
CREATE TABLE migration_forty_sequences (
  name TEXT PRIMARY KEY NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0)
) STRICT, WITHOUT ROWID;

INSERT INTO migration_forty_sequences(name, sequence)
SELECT name, seq FROM sqlite_sequence
WHERE name IN (${sequencedTablesSql});

${rebuiltTablesSql}

${copyRowsSql}

${triggerNames.map((name) => `DROP TRIGGER ${name ?? ""};`).join("\n")}

${dropOldTablesSql}

${renameTablesSql}

${indexesSql}

${triggersSql}

DELETE FROM sqlite_sequence
WHERE name IN (${sequencedTablesSql});

INSERT INTO sqlite_sequence(name, seq)
SELECT name, sequence FROM migration_forty_sequences;

DROP TABLE migration_forty_sequences;
`;
