export const migrationTwentyFourSql = `
CREATE TABLE session_runtime_activations_v24 (
  session_id TEXT PRIMARY KEY,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  runtime TEXT NOT NULL,
  profile TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'launching', 'recovering', 'ready', 'failed')
  ),
  working_directory TEXT NOT NULL,
  runtime_thread_id TEXT,
  runtime_session_id TEXT,
  executable_version TEXT,
  provider_pool_id TEXT CHECK (
    provider_pool_id IS NULL OR (
      length(provider_pool_id) BETWEEN 1 AND 128 AND
      provider_pool_id NOT GLOB '*[^A-Za-z0-9._:-]*'
    )
  ),
  provider_id TEXT CHECK (
    provider_id IS NULL OR (
      length(provider_id) BETWEEN 1 AND 128 AND
      provider_id NOT GLOB '*[^A-Za-z0-9._:-]*'
    )
  ),
  model TEXT CHECK (
    model IS NULL OR (
      length(model) BETWEEN 1 AND 256 AND
      model NOT GLOB '*[^A-Za-z0-9._:/-]*'
    )
  ),
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'activation_failed', 'activation_outcome_unknown', 'runtime_exited'
    )
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (runtime = 'codex' AND profile = 'codex') OR
    (runtime = 'pi' AND profile = 'pi-rpc')
  ),
  CHECK (
    (runtime = 'codex' AND provider_pool_id IS NULL AND provider_id IS NULL AND
      model IS NULL) OR
    (runtime = 'pi' AND (
      (provider_pool_id IS NOT NULL AND provider_id IS NOT NULL AND
        model IS NOT NULL) OR
      (status = 'failed' AND provider_pool_id IS NULL AND provider_id IS NULL AND
        model IS NULL)
    ))
  ),
  CHECK (
    (status IN ('queued', 'launching') AND runtime_thread_id IS NULL AND
      runtime_session_id IS NULL AND executable_version IS NULL AND
      failure_reason IS NULL) OR
    (status IN ('recovering', 'ready') AND runtime_thread_id IS NOT NULL AND
      runtime_session_id IS NOT NULL AND executable_version IS NOT NULL AND
      failure_reason IS NULL) OR
    (status = 'failed' AND runtime_thread_id IS NULL AND
      runtime_session_id IS NULL AND executable_version IS NULL AND
      failure_reason IS NOT NULL)
  ),
  FOREIGN KEY (session_id, runtime, profile)
    REFERENCES sessions(session_id, runtime, profile) ON DELETE RESTRICT
) STRICT;

INSERT INTO session_runtime_activations_v24(
  session_id, command_id, runtime, profile, status, working_directory,
  runtime_thread_id, runtime_session_id, executable_version,
  provider_pool_id, provider_id, model, failure_reason, created_at, updated_at
)
SELECT session_id, command_id, runtime, profile,
  CASE WHEN runtime = 'pi' THEN 'failed' ELSE status END,
  working_directory,
  CASE WHEN runtime = 'pi' THEN NULL ELSE runtime_thread_id END,
  CASE WHEN runtime = 'pi' THEN NULL ELSE runtime_session_id END,
  CASE WHEN runtime = 'pi' THEN NULL ELSE executable_version END,
  NULL, NULL, NULL,
  CASE WHEN runtime = 'pi' THEN 'activation_failed' ELSE failure_reason END,
  created_at, updated_at
FROM session_runtime_activations;

UPDATE sessions
SET state = 'failed', revision = revision + 1
WHERE runtime = 'pi' AND EXISTS (
  SELECT 1 FROM session_runtime_activations
  WHERE session_runtime_activations.session_id = sessions.session_id
    AND session_runtime_activations.status <> 'failed'
);

CREATE TABLE migration_twenty_four_pending_turns (
  turn_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  next_session_revision INTEGER NOT NULL,
  target_state TEXT NOT NULL,
  failure_reason TEXT NOT NULL
) STRICT, WITHOUT ROWID;

INSERT INTO migration_twenty_four_pending_turns(
  turn_id, session_id, next_session_revision, target_state, failure_reason
)
SELECT session_turns.turn_id, session_turns.session_id,
  sessions.revision + ROW_NUMBER() OVER (
    PARTITION BY session_turns.session_id ORDER BY session_turns.sequence
  ),
  CASE WHEN session_turns.state = 'queued' THEN 'failed'
    ELSE 'outcome-unknown' END,
  CASE WHEN session_turns.state = 'queued' THEN 'runtime_failed'
    ELSE 'runtime_exited' END
FROM session_turns
JOIN sessions ON sessions.session_id = session_turns.session_id
WHERE sessions.runtime = 'pi'
  AND session_turns.state IN ('queued', 'dispatching', 'running');

UPDATE session_turns
SET state = (
    SELECT target_state FROM migration_twenty_four_pending_turns
    WHERE migration_twenty_four_pending_turns.turn_id = session_turns.turn_id
  ),
  failure_reason = (
    SELECT failure_reason FROM migration_twenty_four_pending_turns
    WHERE migration_twenty_four_pending_turns.turn_id = session_turns.turn_id
  ),
  revision = revision + 1,
  session_revision = (
    SELECT next_session_revision FROM migration_twenty_four_pending_turns
    WHERE migration_twenty_four_pending_turns.turn_id = session_turns.turn_id
  )
WHERE turn_id IN (SELECT turn_id FROM migration_twenty_four_pending_turns);

UPDATE sessions
SET revision = revision + (
  SELECT COUNT(*) FROM migration_twenty_four_pending_turns
  WHERE migration_twenty_four_pending_turns.session_id = sessions.session_id
)
WHERE session_id IN (
  SELECT session_id FROM migration_twenty_four_pending_turns
);

DROP TABLE migration_twenty_four_pending_turns;

DROP TABLE session_runtime_activations;
ALTER TABLE session_runtime_activations_v24
RENAME TO session_runtime_activations;

CREATE INDEX session_runtime_activations_status
ON session_runtime_activations (status, created_at);
`;
