export const migrationFiveSql = `
CREATE TABLE session_runtime_activations (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE RESTRICT,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  runtime TEXT NOT NULL CHECK (runtime = 'codex'),
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'launching', 'recovering', 'ready', 'failed')
  ),
  working_directory TEXT NOT NULL,
  runtime_thread_id TEXT,
  runtime_session_id TEXT,
  executable_version TEXT,
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'activation_failed', 'activation_outcome_unknown', 'runtime_exited'
    )
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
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
  )
) STRICT;

CREATE INDEX session_runtime_activations_status
ON session_runtime_activations (status, created_at);
`;
