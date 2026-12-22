/**
 * Session-bound worker credentials and fan-out guards (S18).
 *
 * `session_credentials` keeps the digest of each credential a Session's
 * launch received, never the credential; one is active per Session, and an
 * ended one stays as evidence with the reason it ended. `session_lineage`
 * records each Session's role, parent and depth from its creation (a
 * Session without a row is a depth-1 worker). `project_session_guards`
 * holds the limits a person set for a Project; its revision lives in
 * `aggregate_revisions`, and a Project without a row has the defaults.
 * `project_guard_previews` keeps the digest of each one-time proof a person
 * confirms a guard change with.
 */
export const migrationFortySevenSql = `
CREATE TABLE session_credentials (
  credential_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(credential_id) = 43 AND substr(credential_id, 1, 11) = 'credential_'
    AND substr(credential_id, 12) NOT GLOB '*[^a-f0-9]*'
  ),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('orchestrator', 'worker')),
  credential_digest TEXT UNIQUE NOT NULL CHECK (
    length(credential_digest) = 71 AND substr(credential_digest, 1, 7) = 'sha256:'
    AND substr(credential_digest, 8) NOT GLOB '*[^a-f0-9]*'
  ),
  state TEXT NOT NULL CHECK (state IN ('active', 'revoked')),
  end_reason TEXT CHECK (end_reason IN (
    'node_restarted', 'replaced', 'runtime_ended'
  )),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK (expires_at > issued_at),
  revoked_at TEXT,
  CHECK (
    (state = 'active' AND end_reason IS NULL AND revoked_at IS NULL) OR
    (state = 'revoked' AND end_reason IS NOT NULL AND revoked_at IS NOT NULL)
  )
) STRICT;
CREATE UNIQUE INDEX session_credentials_one_active
  ON session_credentials(session_id) WHERE state = 'active';
CREATE TRIGGER session_credentials_identity_immutable
BEFORE UPDATE OF credential_id, session_id, role, credential_digest, issued_at,
  expires_at ON session_credentials
BEGIN SELECT RAISE(ABORT, 'A Session credential is immutable'); END;
CREATE TRIGGER session_credentials_revocation_final
BEFORE UPDATE OF state ON session_credentials
WHEN OLD.state = 'revoked'
BEGIN SELECT RAISE(ABORT, 'A revoked Session credential stays revoked'); END;

CREATE TABLE session_lineage (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT
    DEFERRABLE INITIALLY DEFERRED,
  role TEXT NOT NULL CHECK (role IN ('orchestrator', 'worker')),
  parent_session_id TEXT REFERENCES sessions(session_id) ON DELETE RESTRICT,
  depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 4),
  CHECK (parent_session_id IS NULL OR parent_session_id <> session_id),
  CHECK ((parent_session_id IS NULL) = (depth = 1))
) STRICT;
CREATE INDEX session_lineage_parent ON session_lineage(parent_session_id)
  WHERE parent_session_id IS NOT NULL;
CREATE TRIGGER session_lineage_immutable BEFORE UPDATE ON session_lineage
BEGIN SELECT RAISE(ABORT, 'Session lineage is immutable'); END;

CREATE TABLE project_session_guards (
  project_id TEXT PRIMARY KEY NOT NULL
    REFERENCES projects(project_id) ON DELETE RESTRICT,
  max_depth INTEGER NOT NULL CHECK (max_depth BETWEEN 1 AND 4),
  max_live_children INTEGER NOT NULL CHECK (max_live_children BETWEEN 1 AND 64),
  max_messages_per_minute INTEGER NOT NULL
    CHECK (max_messages_per_minute BETWEEN 1 AND 600),
  max_leases_per_session INTEGER NOT NULL
    CHECK (max_leases_per_session BETWEEN 1 AND 64),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE project_guard_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL CHECK (length(proof_digest) = 71),
  input_digest TEXT NOT NULL CHECK (length(input_digest) = 71),
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX project_guard_previews_expiry ON project_guard_previews(expires_at);

CREATE INDEX session_messages_sender_created
  ON session_messages(sender_session_id, created_at);
`;
