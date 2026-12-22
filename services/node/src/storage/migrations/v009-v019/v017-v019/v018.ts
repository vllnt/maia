export const migrationEighteenSql = `
CREATE TABLE invocation_session_attachments (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  attachment_id TEXT UNIQUE NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  process_owner_id TEXT NOT NULL CHECK (
    length(process_owner_id) BETWEEN 1 AND 128
  ),
  credential_digest TEXT UNIQUE NOT NULL CHECK (
    length(credential_digest) = 71 AND
    credential_digest GLOB 'sha256:[0-9a-f]*'
  ),
  allowed_actions_json TEXT NOT NULL CHECK (
    json_valid(allowed_actions_json) AND
    json_type(allowed_actions_json) = 'array' AND
    json_array_length(allowed_actions_json) BETWEEN 1 AND 32 AND
    length(allowed_actions_json) BETWEEN 5 AND 4096
  ),
  state TEXT NOT NULL CHECK (state IN ('active', 'expired', 'revoked')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    unixepoch(expires_at) - unixepoch(issued_at) BETWEEN 1 AND 900
  ),
  CHECK (
    (state = 'active' AND revoked_at IS NULL) OR
    (state IN ('expired', 'revoked') AND revoked_at IS NOT NULL)
  )
) STRICT;

CREATE UNIQUE INDEX invocation_session_attachments_one_active_session
ON invocation_session_attachments(session_id)
WHERE state = 'active';

CREATE UNIQUE INDEX invocation_session_attachments_one_active_owner
ON invocation_session_attachments(process_owner_id)
WHERE state = 'active';

CREATE INDEX invocation_session_attachments_state_expiry
ON invocation_session_attachments(state, expires_at, sequence);
`;
