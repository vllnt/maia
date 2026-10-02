export const migrationSeventeenSql = `
CREATE TABLE execution_active_operations (
  instance_id TEXT PRIMARY KEY NOT NULL REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  operation_kind TEXT NOT NULL CHECK (
    operation_kind IN ('command', 'file-read')
  ),
  operation_id TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

INSERT INTO execution_active_operations(
  instance_id, operation_kind, operation_id, created_at
)
SELECT instance_id, 'command', operation_id, created_at
FROM execution_command_operations
WHERE state IN ('prepared', 'running');

CREATE TABLE execution_file_read_operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT UNIQUE NOT NULL,
  instance_id TEXT NOT NULL REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  relative_path TEXT NOT NULL CHECK (
    length(relative_path) BETWEEN 1 AND 4096
  ),
  state TEXT NOT NULL CHECK (
    state IN ('prepared', 'running', 'succeeded', 'failed', 'outcome_unknown')
  ),
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'file_changed', 'file_not_found', 'file_not_regular', 'file_too_large',
      'path_invalid'
    )
  ),
  bytes_base64 TEXT,
  byte_length INTEGER CHECK (
    byte_length IS NULL OR byte_length BETWEEN 0 AND 65536
  ),
  content_digest TEXT CHECK (
    content_digest IS NULL OR (
      length(content_digest) = 71 AND
      content_digest GLOB 'sha256:[0-9a-f]*'
    )
  ),
  instance_revision INTEGER NOT NULL CHECK (instance_revision >= 2),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('prepared', 'running') AND failure_reason IS NULL AND
      bytes_base64 IS NULL AND byte_length IS NULL AND content_digest IS NULL) OR
    (state = 'succeeded' AND failure_reason IS NULL AND
      bytes_base64 IS NOT NULL AND byte_length IS NOT NULL AND
      content_digest IS NOT NULL) OR
    (state = 'failed' AND failure_reason IS NOT NULL AND
      bytes_base64 IS NULL AND byte_length IS NULL AND content_digest IS NULL) OR
    (state = 'outcome_unknown' AND failure_reason IS NULL AND
      bytes_base64 IS NULL AND byte_length IS NULL AND content_digest IS NULL)
  )
) STRICT;

CREATE INDEX execution_file_read_operations_instance_sequence
ON execution_file_read_operations (instance_id, sequence);

CREATE INDEX execution_file_read_operations_state_sequence
ON execution_file_read_operations (state, sequence);
`;
