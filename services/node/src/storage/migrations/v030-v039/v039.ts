// Vendor executor Sessions keep the reserved ('codex','codex') runtime pair; an
// immutable binding written in the same transaction is what admits them.
export const sessionExecutorBindingsTableSql = `
CREATE TABLE session_executor_bindings (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  executor TEXT NOT NULL CHECK (executor IN ('claude-code', 'codex-cli')),
  connection_id TEXT NOT NULL REFERENCES connections(connection_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX session_executor_bindings_connection
  ON session_executor_bindings(connection_id);
`;

export const migrationThirtyNineSql = `${sessionExecutorBindingsTableSql}
CREATE TRIGGER session_executor_bindings_match_connection
BEFORE INSERT ON session_executor_bindings
WHEN NOT EXISTS (
  SELECT 1 FROM connections
  WHERE connection_id = NEW.connection_id AND executor = NEW.executor
)
BEGIN SELECT RAISE(ABORT, 'Session executor binding does not match its connection'); END;
CREATE TRIGGER session_executor_bindings_immutable_update
BEFORE UPDATE ON session_executor_bindings
BEGIN SELECT RAISE(ABORT, 'Session executor binding is immutable'); END;
CREATE TRIGGER session_executor_bindings_immutable_delete
BEFORE DELETE ON session_executor_bindings
BEGIN SELECT RAISE(ABORT, 'Session executor binding is immutable'); END;

DROP TRIGGER sessions_fixed_pi_insert;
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

DROP TRIGGER session_runtime_activations_fixed_pi_insert;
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
