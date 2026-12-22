/**
 * Session stop and resume. A stopped activation is terminal until a person
 * resumes it; stopped and failed activations may keep the runtime thread
 * identity so that resume reopens the same vendor thread.
 */
export const migrationFortyOneSql = `
CREATE TABLE session_runtime_activations_v41 (
  session_id TEXT PRIMARY KEY,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  runtime TEXT NOT NULL,
  profile TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'launching', 'recovering', 'ready', 'failed', 'stopped')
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
      (status IN ('failed', 'stopped') AND provider_pool_id IS NULL AND
        provider_id IS NULL AND model IS NULL)
    ))
  ),
  CHECK (
    (runtime_thread_id IS NULL AND runtime_session_id IS NULL AND
      executable_version IS NULL) OR
    (runtime_thread_id IS NOT NULL AND runtime_session_id IS NOT NULL AND
      executable_version IS NOT NULL)
  ),
  CHECK (
    (status IN ('queued', 'launching') AND runtime_thread_id IS NULL AND
      failure_reason IS NULL) OR
    (status IN ('recovering', 'ready') AND runtime_thread_id IS NOT NULL AND
      failure_reason IS NULL) OR
    (status = 'failed' AND failure_reason IS NOT NULL) OR
    (status = 'stopped' AND failure_reason IS NULL)
  ),
  FOREIGN KEY (session_id, runtime, profile)
    REFERENCES sessions(session_id, runtime, profile) ON DELETE RESTRICT
) STRICT;

INSERT INTO session_runtime_activations_v41(
  session_id, command_id, runtime, profile, status, working_directory,
  runtime_thread_id, runtime_session_id, executable_version,
  provider_pool_id, provider_id, model, failure_reason, created_at, updated_at
)
SELECT session_id, command_id, runtime, profile, status, working_directory,
  runtime_thread_id, runtime_session_id, executable_version,
  provider_pool_id, provider_id, model, failure_reason, created_at, updated_at
FROM session_runtime_activations;

DROP TABLE session_runtime_activations;
ALTER TABLE session_runtime_activations_v41
RENAME TO session_runtime_activations;

CREATE INDEX session_runtime_activations_status
ON session_runtime_activations (status, created_at);

CREATE TRIGGER session_runtime_activations_runtime_profile_immutable
BEFORE UPDATE OF runtime, profile ON session_runtime_activations
WHEN NEW.runtime <> OLD.runtime OR NEW.profile <> OLD.profile
BEGIN
  SELECT RAISE(ABORT, 'Session activation runtime identity is immutable');
END;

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
