import {
  migrationFourteenSql,
  migrationThirteenSql,
} from "../../v009-v019/index.js";

const tableNames = [
  "pi_rpc_authorization_plans",
  "pi_rpc_authorization_revisions",
  "pi_rpc_authorization_permits",
  "pi_rpc_authorization_permit_rollups",
  "pi_rpc_authorization_command_replays",
] as const;

const sequencedTablesSql =
  "'pi_rpc_authorization_revisions', 'pi_rpc_authorization_permits'";

const replaceExactly = (
  sql: string,
  edit: {
    readonly count: number;
    readonly replacement: string;
    readonly search: string;
  },
): string => {
  if (sql.split(edit.search).length - 1 !== edit.count) {
    throw new TypeError(`Migration 59 cannot find: ${edit.search}`);
  }
  return sql.replaceAll(edit.search, edit.replacement);
};

const statements = migrationThirteenSql
  .trim()
  .split(/\n(?=CREATE )/u)
  .map((statement) => statement.trim());

/** The table the statement belongs to: a CREATE TABLE, an index or a trigger. */
const belongsToChain = (statement: string): boolean =>
  tableNames.some(
    (name) =>
      statement.startsWith(`CREATE TABLE ${name} (`) ||
      statement.includes(`ON ${name} (`) ||
      statement.includes(`\nON ${name}\n`) ||
      statement.includes(`\nBEFORE UPDATE ON ${name}\n`) ||
      statement.includes(`\nBEFORE DELETE ON ${name}\n`),
  );

const statementsOfKind = (prefix: RegExp): readonly string[] =>
  statements.filter(
    (statement) => prefix.test(statement) && belongsToChain(statement),
  );

/**
 * Version 14 rebuilt the permit table; its final shape is the one stored, so
 * that text replaces the version-thirteen permit table.
 */
const permitTablePattern =
  /CREATE TABLE pi_rpc_authorization_permits_v14 \([\s\S]*?\n\) STRICT;/gu;

const permitTableSql = (): string => {
  const matches = migrationFourteenSql.match(permitTablePattern) ?? [];
  const [statement] = matches;
  if (statement === undefined || matches.length !== 1) {
    throw new TypeError(
      "Migration 59 cannot find the version-14 permit table.",
    );
  }
  return statement.replace(
    "CREATE TABLE pi_rpc_authorization_permits_v14 (",
    "CREATE TABLE pi_rpc_authorization_permits (",
  );
};

const currentTableStatements = statementsOfKind(/^CREATE TABLE /u).map(
  (statement) =>
    statement.startsWith("CREATE TABLE pi_rpc_authorization_permits (")
      ? permitTableSql()
      : statement,
);

const edits = [
  {
    count: 1,
    replacement: "CHECK (interpreter_version IN ('24.19.0', '24.22.1'))",
    search: "CHECK (interpreter_version = '24.19.0')",
  },
  {
    count: 1,
    replacement: "REFERENCES pi_rpc_authorization_plans_v59(plan_id)",
    search: "REFERENCES pi_rpc_authorization_plans(plan_id)",
  },
  {
    count: 3,
    replacement:
      "REFERENCES pi_rpc_authorization_revisions_v59(authorization_revision)",
    search: "REFERENCES pi_rpc_authorization_revisions(authorization_revision)",
  },
  ...tableNames.map((name) => ({
    count: 1,
    replacement: `CREATE TABLE ${name}_v59 (`,
    search: `CREATE TABLE ${name} (`,
  })),
] as const;

const rebuiltTablesSql = edits.reduce(
  replaceExactly,
  currentTableStatements.join("\n\n"),
);

const indexesSql = statementsOfKind(/^CREATE (?:UNIQUE )?INDEX /u).join("\n\n");

const triggersSql = statementsOfKind(/^CREATE TRIGGER /u).join("\n\n");

const triggerNames = [...triggersSql.matchAll(/^CREATE TRIGGER (\S+)$/gmu)].map(
  ([, name]) => name,
);

const copyRowsSql = tableNames
  .map((name) => `INSERT INTO ${name}_v59 SELECT * FROM ${name};`)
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
  .map((name) => `ALTER TABLE ${name}_v59 RENAME TO ${name};`)
  .join("\n");

/**
 * Version 59 moves the Pi RPC interpreter pin from Node 24.19.0 to 24.22.1,
 * the October 2026 security release. SQLite cannot alter a CHECK constraint,
 * and the plan table is the parent of the other four Pi RPC authorization
 * tables, so the whole chain is rebuilt from the frozen version-13 and
 * version-14 text; the rebuilt tables differ in the interpreter-version CHECK
 * alone. The CHECK admits both versions so every stored plan survives. A new
 * plan must carry the pinned version, which the application enforces; a plan
 * lives five minutes.
 */
export const migrationFiftyNineSql = `
CREATE TABLE migration_fifty_nine_sequences (
  name TEXT PRIMARY KEY NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0)
) STRICT, WITHOUT ROWID;

INSERT INTO migration_fifty_nine_sequences(name, sequence)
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
SELECT name, sequence FROM migration_fifty_nine_sequences;

DROP TABLE migration_fifty_nine_sequences;
`;
