import { migrationElevenSql } from "../v009-v019/index.js";

const permits = "integration_authorization_permits";

const statements = migrationElevenSql
  .trim()
  .split(/\n(?=CREATE )/u)
  .map((statement) => statement.trim());

const permitStatements = (prefix: string): readonly string[] =>
  statements.filter(
    (statement) =>
      statement.startsWith(prefix) &&
      (statement.includes(`ON ${permits} (`) ||
        statement.includes(`ON ${permits}\n`) ||
        statement.startsWith(`CREATE TABLE ${permits} (`)),
  );

const replaceOnce = (
  sql: string,
  edit: { readonly replacement: string; readonly search: string },
): string => {
  if (sql.split(edit.search).length !== 2) {
    throw new TypeError(`Migration 56 cannot find: ${edit.search}`);
  }
  return sql.replace(edit.search, edit.replacement);
};

/** The version-forty permit table, with a start window of up to 15 seconds. */
const rebuiltPermitsSql = [
  {
    replacement: "CHECK (integration IN ('claude-code', 'codex'))",
    search: "CHECK (integration = 'codex')",
  },
  {
    replacement: `CHECK (
    (integration = 'codex' AND owner_kind IN ('codex-probe', 'codex-session')) OR
    (integration = 'claude-code' AND owner_kind = 'claude-code-session')
  )`,
    search: "CHECK (owner_kind IN ('codex-probe', 'codex-session'))",
  },
  {
    replacement:
      "CHECK (expires_at_ms > issued_at_ms AND expires_at_ms <= issued_at_ms + 15000)",
    search: "CHECK (expires_at_ms = issued_at_ms + 2000)",
  },
  {
    replacement: `CREATE TABLE ${permits}_v56 (`,
    search: `CREATE TABLE ${permits} (`,
  },
].reduce(replaceOnce, permitStatements("CREATE TABLE ").join(""));

const permitIndexesSql = permitStatements("CREATE INDEX ").join("\n\n");
const permitTriggersSql = permitStatements("CREATE TRIGGER ").join("\n\n");

const failureColumnsSql = (table: string): string => `
ALTER TABLE ${table} ADD COLUMN failure_code TEXT CHECK (
  failure_code IS NULL OR (
    length(failure_code) BETWEEN 1 AND 64 AND
    failure_code NOT GLOB '*[^a-z0-9._-]*'
  )
);
ALTER TABLE ${table} ADD COLUMN failure_message TEXT CHECK (
  failure_message IS NULL OR
  length(CAST(failure_message AS BLOB)) BETWEEN 1 AND 256
);`;

/** The Session runtime and turn failure columns, alone. */
export const runtimeFailureColumnsSql = `${failureColumnsSql("session_runtime_activations")}
${failureColumnsSql("session_turns")}`;

/** Removes the failure columns again, for fixtures that restore an older shape. */
export const dropRuntimeFailureColumnsSql = [
  "session_runtime_activations",
  "session_turns",
]
  .flatMap((table) =>
    ["failure_code", "failure_message"].map(
      (column) => `ALTER TABLE ${table} DROP COLUMN ${column};`,
    ),
  )
  .join("\n");

/**
 * Version 56 records why a Session runtime or a turn failed, as a protocol
 * error code and a short message Maia wrote, and widens the integration
 * permit start window from 2 to 15 seconds: hashing the vouched executable
 * for eight parallel launches on a loaded host outlasted 2 seconds.
 */
export const migrationFiftySixSql = `
${runtimeFailureColumnsSql}

CREATE TABLE migration_fifty_four_sequences (
  name TEXT PRIMARY KEY NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0)
) STRICT, WITHOUT ROWID;

INSERT INTO migration_fifty_four_sequences(name, sequence)
SELECT name, seq FROM sqlite_sequence WHERE name = '${permits}';

${rebuiltPermitsSql}

INSERT INTO ${permits}_v56 SELECT * FROM ${permits};

DROP TRIGGER integration_authorization_permit_unsettled_limit_insert;
DROP TABLE ${permits};
ALTER TABLE ${permits}_v56 RENAME TO ${permits};

${permitIndexesSql}

${permitTriggersSql}

DELETE FROM sqlite_sequence WHERE name = '${permits}';
INSERT INTO sqlite_sequence(name, seq)
SELECT name, sequence FROM migration_fifty_four_sequences;
DROP TABLE migration_fifty_four_sequences;
`;
