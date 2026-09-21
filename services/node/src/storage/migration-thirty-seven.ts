export const migrationThirtySevenSql = `
CREATE TABLE interactions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK (sequence > 0),
  interaction_id TEXT UNIQUE NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  CHECK (length(CAST(record_json AS BLOB)) <= 16384),
  CHECK (json_extract(record_json, '$.interactionId') IS interaction_id),
  CHECK (json_extract(record_json, '$.projectId') IS project_id),
  CHECK (json_extract(record_json, '$.sessionId') IS session_id),
  CHECK (json_extract(record_json, '$.requestingActorId') IS actor_id),
  CHECK (json_extract(record_json, '$.createdAt') IS created_at),
  CHECK (json_extract(record_json, '$.expiresAt') IS expires_at),
  CHECK (json_extract(record_json, '$.schemaVersion') IS 'maia.interaction/v1'),
  CHECK (json_extract(record_json, '$.lifecycleStatus') IS 'pending'),
  CHECK (json_extract(record_json, '$.revision') IS '1'),
  CHECK (json_type(record_json, '$.activationId') IS 'null'),
  CHECK (json_type(record_json, '$.answeredAt') IS 'null'),
  CHECK (json_extract(record_json, '$.wakeDisposition') IS 'record-only'),
  CHECK (json_type(record_json, '$.answer') IS NULL),
  CHECK (json_type(record_json, '$.respondingActorId') IS NULL),
  CHECK (json_type(record_json, '$.responseDigest') IS NULL),
  CHECK (expires_at IS NULL OR expires_at > created_at)
) STRICT;
CREATE INDEX interactions_scope_sequence
  ON interactions(project_id, session_id, actor_id, sequence);
CREATE INDEX interactions_session_expiry ON interactions(session_id, expires_at);

CREATE TRIGGER interactions_require_session_scope
BEFORE INSERT ON interactions
WHEN NOT EXISTS (
  SELECT 1 FROM sessions JOIN workspaces USING(workspace_id)
  WHERE sessions.session_id = NEW.session_id AND workspaces.project_id = NEW.project_id
)
BEGIN SELECT RAISE(ABORT, 'interaction Session scope mismatch'); END;
CREATE TRIGGER interactions_immutable_update BEFORE UPDATE ON interactions
BEGIN SELECT RAISE(ABORT, 'interaction creation is immutable'); END;
CREATE TRIGGER interactions_immutable_delete BEFORE DELETE ON interactions
BEGIN SELECT RAISE(ABORT, 'interaction creation is immutable'); END;
CREATE TRIGGER interactions_immutable_replace BEFORE INSERT ON interactions
WHEN EXISTS (SELECT 1 FROM interactions WHERE interaction_id = NEW.interaction_id OR sequence = NEW.sequence)
BEGIN SELECT RAISE(ABORT, 'interaction creation is immutable'); END;

CREATE TABLE interaction_resolutions (
  interaction_id TEXT PRIMARY KEY NOT NULL REFERENCES interactions(interaction_id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL CHECK (lifecycle_status IN ('answered', 'cancelled')),
  resolved_at TEXT NOT NULL,
  answer_json TEXT,
  response_digest TEXT,
  CHECK (
    (lifecycle_status = 'cancelled' AND answer_json IS NULL AND response_digest IS NULL) OR
    (lifecycle_status = 'answered' AND answer_json IS NOT NULL AND json_valid(answer_json)
      AND length(CAST(answer_json AS BLOB)) <= 65536 AND response_digest IS NOT NULL
      AND length(response_digest) = 71 AND substr(response_digest, 1, 7) = 'sha256:')
  )
) STRICT, WITHOUT ROWID;
CREATE TRIGGER interaction_resolutions_require_owner_time
BEFORE INSERT ON interaction_resolutions
WHEN NOT EXISTS (
  SELECT 1 FROM interactions WHERE interaction_id = NEW.interaction_id AND actor_id = NEW.actor_id
    AND NEW.resolved_at >= created_at AND (expires_at IS NULL OR NEW.resolved_at < expires_at)
)
BEGIN SELECT RAISE(ABORT, 'interaction resolution owner or time mismatch'); END;
CREATE TRIGGER interaction_resolutions_immutable_update BEFORE UPDATE ON interaction_resolutions
BEGIN SELECT RAISE(ABORT, 'interaction resolution is immutable'); END;
CREATE TRIGGER interaction_resolutions_immutable_delete BEFORE DELETE ON interaction_resolutions
BEGIN SELECT RAISE(ABORT, 'interaction resolution is immutable'); END;
CREATE TRIGGER interaction_resolutions_immutable_replace BEFORE INSERT ON interaction_resolutions
WHEN EXISTS (SELECT 1 FROM interaction_resolutions WHERE interaction_id = NEW.interaction_id)
BEGIN SELECT RAISE(ABORT, 'interaction resolution is immutable'); END;
`;
