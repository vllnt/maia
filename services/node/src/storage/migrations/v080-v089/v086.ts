/**
 * The executor registry decides which ids exist, so a binding keeps the id
 * grammar as its check, not the two vendor names. SQLite cannot relax a table
 * constraint, so this rebuilds `session_executor_bindings`. Two Session
 * triggers read it, so they go first and return with their v39 text.
 */
export const migrationEightySixSql = `
DROP TRIGGER sessions_admitted_runtime_insert;
DROP TRIGGER session_runtime_activations_admitted_runtime_insert;

CREATE TABLE session_executor_bindings_v86 (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  executor TEXT NOT NULL CHECK (
    length(executor) BETWEEN 1 AND 63 AND executor GLOB '[a-z]*'
    AND executor NOT GLOB '*[^a-z0-9-]*'
  ),
  connection_id TEXT NOT NULL REFERENCES connections(connection_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  model TEXT CHECK (
    model IS NULL OR (
      length(model) BETWEEN 1 AND 256 AND model NOT GLOB '*[^A-Za-z0-9._:/@-]*'
    )
  ),
  effort TEXT CHECK (
    effort IS NULL OR (length(effort) BETWEEN 1 AND 16
      AND effort NOT GLOB '*[^a-z]*')
  )
) STRICT, WITHOUT ROWID;
INSERT INTO session_executor_bindings_v86(session_id, executor, connection_id,
  created_at, model, effort)
SELECT session_id, executor, connection_id, created_at, model, effort
FROM session_executor_bindings;
DROP TABLE session_executor_bindings;
ALTER TABLE session_executor_bindings_v86 RENAME TO session_executor_bindings;

CREATE INDEX session_executor_bindings_connection
  ON session_executor_bindings(connection_id);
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
CREATE TRIGGER session_executor_bindings_immutable_update
BEFORE UPDATE ON session_executor_bindings
BEGIN SELECT RAISE(ABORT, 'Session executor binding is immutable'); END;
CREATE TRIGGER session_executor_bindings_immutable_delete
BEFORE DELETE ON session_executor_bindings
BEGIN SELECT RAISE(ABORT, 'Session executor binding is immutable'); END;

CREATE TRIGGER sessions_admitted_runtime_insert
BEFORE INSERT ON sessions
WHEN NOT (
  (NEW.runtime = 'pi' AND NEW.profile = 'pi-rpc')
  OR (
    NEW.runtime = 'codex' AND NEW.profile = 'codex'
    AND EXISTS (SELECT 1 FROM session_executor_bindings WHERE session_id = NEW.session_id)
  )
)
BEGIN SELECT RAISE(ABORT, 'new Sessions require Pi identity or an executor binding'); END;
CREATE TRIGGER session_runtime_activations_admitted_runtime_insert
BEFORE INSERT ON session_runtime_activations
WHEN NOT (
  (NEW.runtime = 'pi' AND NEW.profile = 'pi-rpc')
  OR (
    NEW.runtime = 'codex' AND NEW.profile = 'codex'
    AND EXISTS (SELECT 1 FROM session_executor_bindings WHERE session_id = NEW.session_id)
  )
)
BEGIN SELECT RAISE(ABORT, 'new Session activations require Pi identity or an executor binding'); END;
`;
