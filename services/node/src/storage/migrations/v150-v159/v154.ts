/**
 * Live view of each vendor Session's current executor binding: the highest
 * immutable `sequence` row while the Session runs a vendor executor (`codex`).
 * Switching a Session to Pi keeps its prior rows in `session_executor_bindings`
 * as audit history while removing it from live vendor reads and slot caps.
 */
export const sessionCurrentBindingViewSql = `
CREATE VIEW session_current_binding AS
SELECT binding.session_id, binding.sequence, binding.executor,
  binding.connection_id, binding.created_at, binding.model, binding.effort
FROM session_executor_bindings AS binding
JOIN sessions ON sessions.session_id = binding.session_id
WHERE sessions.runtime = 'codex'
  AND binding.sequence = (
    SELECT max(latest.sequence) FROM session_executor_bindings AS latest
    WHERE latest.session_id = binding.session_id
  );
`;

/** Generation and requested-model columns stamped on claimed turns. */
export const turnAttributionColumnsSql = `
ALTER TABLE session_turns ADD COLUMN runtime_thread_id TEXT CHECK (
  runtime_thread_id IS NULL OR length(runtime_thread_id) > 0
);
ALTER TABLE session_turns ADD COLUMN activation_command_id TEXT CHECK (
  activation_command_id IS NULL OR length(activation_command_id) > 0
);
ALTER TABLE session_turns ADD COLUMN requested_model TEXT CHECK (
  requested_model IS NULL OR length(requested_model) BETWEEN 1 AND 256
);
`;

const steeredSourceTurnIdSql = `(SELECT json_extract(te.payload_json, '$.sourceTurnId')
   FROM domain_events AS te
   WHERE te.aggregate_type = 'session'
     AND te.aggregate_id = session_turns.session_id
     AND te.event_type = 'turn.steered'
     AND json_extract(te.payload_json, '$.turnId') = session_turns.turn_id
     AND json_extract(te.payload_json, '$.sourceTurnId') IS NOT NULL
   ORDER BY te.aggregate_sequence DESC LIMIT 1)`;

const claimTurnIdSql = `COALESCE(${steeredSourceTurnIdSql}, session_turns.turn_id)`;

const turnEventSequenceSql = (eventType: string) =>
  `(SELECT max(te.aggregate_sequence) FROM domain_events AS te
   WHERE te.aggregate_type = 'session'
     AND te.aggregate_id = session_turns.session_id
     AND te.event_type = '${eventType}'
     AND json_extract(te.payload_json, '$.turnId') = ${claimTurnIdSql})`;

const claimSequenceSql = `COALESCE(
  ${turnEventSequenceSql("turn.dispatching")},
  ${turnEventSequenceSql("turn.started")},
  session_turns.session_revision
)`;

const claimModelSql = `COALESCE(
  (SELECT json_extract(se.payload_json, '$.model')
   FROM domain_events AS se
   WHERE se.aggregate_type = 'session'
     AND se.aggregate_id = session_turns.session_id
     AND se.event_type = 'session.settings.changed'
     AND json_extract(se.payload_json, '$.model') IS NOT NULL
     AND se.aggregate_sequence <= ${claimSequenceSql}
   ORDER BY se.aggregate_sequence DESC LIMIT 1),
  (SELECT binding.model FROM session_executor_bindings AS binding
   WHERE binding.session_id = session_turns.session_id AND binding.sequence = 1)
)`;

const currentGenerationSupportedSql = `(
  NOT EXISTS (
    SELECT 1 FROM domain_events AS started
    WHERE started.aggregate_type = 'session'
      AND started.aggregate_id = session_turns.session_id
      AND started.event_type = 'session.runtime.started'
  )
  OR EXISTS (
    SELECT 1 FROM domain_events AS te
    WHERE te.aggregate_type = 'session'
      AND te.aggregate_id = session_turns.session_id
      AND te.event_type IN ('turn.dispatching', 'turn.started', 'turn.steered')
      AND json_extract(te.payload_json, '$.turnId') = session_turns.turn_id
      AND te.aggregate_sequence > (
        SELECT max(started.aggregate_sequence) FROM domain_events AS started
        WHERE started.aggregate_type = 'session'
          AND started.aggregate_id = session_turns.session_id
          AND started.event_type = 'session.runtime.started'
      )
  )
)`;

/**
 * Rebuilds `session_executor_bindings` as an immutable sequence per Session
 * (`PRIMARY KEY (session_id, sequence)`), adds `session_current_binding` for
 * live vendor reads, narrows `sessions_runtime_profile_immutable` without
 * weakening `session_runtime_activations`'s restrictive FK, and adds
 * `runtime_thread_id`, `activation_command_id` and `requested_model` on
 * `session_turns` so cost deltas, activation emptiness and historical refusals
 * stay scoped to the generation and binding that ran each turn.
 */
export const migrationOneHundredFiftyFourSql = `
DROP TRIGGER sessions_admitted_runtime_insert;
DROP TRIGGER session_runtime_activations_admitted_runtime_insert;

CREATE TABLE session_executor_bindings_v154 (
  session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  sequence INTEGER NOT NULL DEFAULT 1 CHECK (sequence >= 1),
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
  ),
  PRIMARY KEY (session_id, sequence)
) STRICT, WITHOUT ROWID;

INSERT INTO session_executor_bindings_v154(
  session_id, sequence, executor, connection_id, created_at, model, effort
)
SELECT session_id, 1, executor, connection_id, created_at, model, effort
FROM session_executor_bindings;

DROP TABLE session_executor_bindings;
ALTER TABLE session_executor_bindings_v154 RENAME TO session_executor_bindings;

CREATE INDEX session_executor_bindings_connection
  ON session_executor_bindings(connection_id);
CREATE TRIGGER session_executor_bindings_match_connection
BEFORE INSERT ON session_executor_bindings
WHEN NOT (
  EXISTS (
    SELECT 1 FROM connection_gateways WHERE connection_id = NEW.connection_id
  )
  OR EXISTS (
    SELECT 1 FROM connections
    WHERE connection_id = NEW.connection_id AND executor = NEW.executor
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

DROP TRIGGER sessions_runtime_profile_immutable;
CREATE TRIGGER sessions_runtime_profile_immutable
BEFORE UPDATE OF runtime, profile ON sessions
WHEN (NEW.runtime <> OLD.runtime OR NEW.profile <> OLD.profile)
  AND NOT (
    (NEW.runtime = 'pi' AND NEW.profile = 'pi-rpc')
    OR (
      NEW.runtime = 'codex' AND NEW.profile = 'codex'
      AND EXISTS (SELECT 1 FROM session_executor_bindings WHERE session_id = NEW.session_id)
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'Session runtime identity requires Pi identity or an executor binding');
END;

${sessionCurrentBindingViewSql}
${turnAttributionColumnsSql}

UPDATE session_turns
SET (runtime_thread_id, activation_command_id) = (
  SELECT runtime_thread_id, command_id FROM session_runtime_activations
  WHERE session_runtime_activations.session_id = session_turns.session_id
)
WHERE runtime_thread_id IS NULL
  AND (runtime_turn_id IS NOT NULL OR state NOT IN ('queued', 'failed'))
  AND EXISTS (
    SELECT 1 FROM session_runtime_activations
    WHERE session_runtime_activations.session_id = session_turns.session_id
      AND session_runtime_activations.runtime_thread_id IS NOT NULL
  )
  AND ${currentGenerationSupportedSql};

UPDATE session_turns
SET harness = COALESCE(harness, (
      SELECT executor FROM session_executor_bindings
      WHERE session_id = session_turns.session_id AND sequence = 1
    )),
    connection_id = COALESCE(connection_id, (
      SELECT connection_id FROM session_executor_bindings
      WHERE session_id = session_turns.session_id AND sequence = 1
    )),
    requested_model = COALESCE(requested_model, ${claimModelSql}),
    model = COALESCE(model, ${claimModelSql})
WHERE (
    state IN ('dispatching', 'running', 'completed')
    OR (state = 'failed' AND failure_code = 'model_rejected')
  )
  AND EXISTS (
    SELECT 1 FROM session_executor_bindings
    WHERE session_id = session_turns.session_id AND sequence = 1
  );
`;
