/**
 * Gateway Connections. A gateway is a `connections` row that a
 * `connection_gateways` row marks with its base URL; every projection reads
 * the kind from that marker. The v38 CHECK predates gateways and its table
 * cannot be rebuilt while Sessions reference it (D-012), so a gateway row
 * keeps `executor = 'codex-cli'` as an inert placeholder that no projection
 * returns. The API key never reaches this database: it lives in an
 * owner-private file under the Connection's Maia-managed root.
 *
 * A Session on a gateway binds the executor it asked for and may fix a
 * model; a vendor account still binds its own executor and no model.
 */
/** The model a gateway Session fixed; fixtures that seed v39 bindings reuse it. */
export const sessionExecutorBindingModelSql = `
ALTER TABLE session_executor_bindings ADD COLUMN model TEXT CHECK (
  model IS NULL OR (
    length(model) BETWEEN 1 AND 256 AND model NOT GLOB '*[^A-Za-z0-9._:/@-]*'
  )
);
`;

export const migrationFortyFiveSql = `
CREATE TABLE connection_gateways (
  connection_id TEXT PRIMARY KEY NOT NULL
    REFERENCES connections(connection_id) ON DELETE RESTRICT,
  base_url TEXT NOT NULL CHECK (
    length(base_url) BETWEEN 9 AND 2048
    AND (
      base_url GLOB 'https://?*'
      OR base_url = 'http://localhost'
      OR base_url GLOB 'http://localhost[:/]*'
      OR base_url GLOB 'http://127.[0-9]*'
      OR base_url GLOB 'http://[[]::1]*'
    )
    AND base_url NOT GLOB '*/'
    AND base_url NOT GLOB '*/v1'
  ),
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TRIGGER connection_gateways_managed_row
BEFORE INSERT ON connection_gateways
WHEN NOT EXISTS (
  SELECT 1 FROM connections
  WHERE connection_id = NEW.connection_id
    AND config_root_kind = 'maia-managed' AND executor = 'codex-cli'
)
BEGIN SELECT RAISE(ABORT, 'a gateway needs its placeholder Maia-managed connection row'); END;
CREATE TRIGGER connection_gateways_immutable
BEFORE UPDATE ON connection_gateways
BEGIN SELECT RAISE(ABORT, 'a gateway base URL is immutable'); END;
CREATE TRIGGER connection_gateways_retained
BEFORE DELETE ON connection_gateways
BEGIN SELECT RAISE(ABORT, 'gateways are disabled, never deleted'); END;

${sessionExecutorBindingModelSql}
DROP TRIGGER session_executor_bindings_match_connection;
CREATE TRIGGER session_executor_bindings_match_connection
BEFORE INSERT ON session_executor_bindings
WHEN NOT (
  EXISTS (
    SELECT 1 FROM connection_gateways WHERE connection_id = NEW.connection_id
  )
  OR (
    NEW.model IS NULL AND EXISTS (
      SELECT 1 FROM connections
      WHERE connection_id = NEW.connection_id AND executor = NEW.executor
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'Session executor binding does not match its connection'); END;
`;
