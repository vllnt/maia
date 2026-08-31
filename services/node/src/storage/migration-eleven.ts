export const migrationElevenSql = `
CREATE TABLE integration_authorization_plans (
  plan_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(plan_id) BETWEEN 1 AND 128 AND
    plan_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  integration TEXT NOT NULL CHECK (integration = 'codex'),
  target_count INTEGER NOT NULL CHECK (target_count = 1),
  target_adapter TEXT NOT NULL CHECK (target_adapter = 'codex'),
  executable_path TEXT NOT NULL CHECK (
    length(executable_path) BETWEEN 1 AND 4096 AND
    substr(executable_path, 1, 1) = '/'
  ),
  executable_sha256 TEXT NOT NULL CHECK (
    length(executable_sha256) = 64 AND executable_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  adapter_version TEXT NOT NULL CHECK (
    length(adapter_version) BETWEEN 1 AND 128 AND
    adapter_version NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  owner_kinds_json TEXT NOT NULL CHECK (json_valid(owner_kinds_json)),
  sandbox_policy_revision TEXT NOT NULL CHECK (
    length(sandbox_policy_revision) BETWEEN 1 AND 128 AND
    sandbox_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  vouch_policy_revision TEXT NOT NULL CHECK (
    length(vouch_policy_revision) BETWEEN 1 AND 128 AND
    vouch_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  plan_json TEXT NOT NULL CHECK (json_valid(plan_json)),
  plan_digest TEXT NOT NULL CHECK (
    length(plan_digest) = 64 AND plan_digest NOT GLOB '*[^a-f0-9]*'
  ),
  plan_bytes INTEGER NOT NULL CHECK (plan_bytes BETWEEN 1 AND 8192),
  created_at TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  expires_at TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms = created_at_ms + 300000)
) STRICT;

CREATE INDEX integration_authorization_plans_digest
ON integration_authorization_plans (plan_digest);

CREATE INDEX integration_authorization_plans_expiry
ON integration_authorization_plans (integration, expires_at_ms);

CREATE TABLE integration_authorization_revisions (
  authorization_revision INTEGER PRIMARY KEY AUTOINCREMENT,
  integration TEXT NOT NULL CHECK (integration = 'codex'),
  state TEXT NOT NULL CHECK (
    state IN ('active', 'replaced', 'revoking', 'revoked', 'cleanup_unknown')
  ),
  plan_id TEXT NOT NULL REFERENCES integration_authorization_plans(plan_id)
    ON DELETE RESTRICT,
  plan_digest TEXT NOT NULL CHECK (
    length(plan_digest) = 64 AND plan_digest NOT GLOB '*[^a-f0-9]*'
  ),
  executable_path TEXT NOT NULL CHECK (
    length(executable_path) BETWEEN 1 AND 4096 AND
    substr(executable_path, 1, 1) = '/'
  ),
  executable_sha256 TEXT NOT NULL CHECK (
    length(executable_sha256) = 64 AND executable_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  adapter_version TEXT NOT NULL CHECK (
    length(adapter_version) BETWEEN 1 AND 128 AND
    adapter_version NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  owner_kinds_json TEXT NOT NULL CHECK (json_valid(owner_kinds_json)),
  sandbox_policy_revision TEXT NOT NULL CHECK (
    length(sandbox_policy_revision) BETWEEN 1 AND 128 AND
    sandbox_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  vouch_policy_revision TEXT NOT NULL CHECK (
    length(vouch_policy_revision) BETWEEN 1 AND 128 AND
    vouch_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  replaced_by_revision INTEGER
    REFERENCES integration_authorization_revisions(authorization_revision)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  revocation_started_at TEXT,
  terminalized_at TEXT,
  cleanup_unknown_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state = 'active' AND replaced_by_revision IS NULL AND
      revocation_started_at IS NULL AND terminalized_at IS NULL AND
      cleanup_unknown_at IS NULL) OR
    (state = 'replaced' AND replaced_by_revision IS NOT NULL AND
      revocation_started_at IS NULL AND terminalized_at IS NULL AND
      cleanup_unknown_at IS NULL) OR
    (state = 'revoking' AND replaced_by_revision IS NULL AND
      revocation_started_at IS NOT NULL AND terminalized_at IS NULL AND
      cleanup_unknown_at IS NULL) OR
    (state = 'revoked' AND replaced_by_revision IS NULL AND
      revocation_started_at IS NOT NULL AND terminalized_at IS NOT NULL AND
      cleanup_unknown_at IS NULL) OR
    (state = 'cleanup_unknown' AND replaced_by_revision IS NULL AND
      revocation_started_at IS NOT NULL AND terminalized_at IS NULL AND
      cleanup_unknown_at IS NOT NULL)
  )
) STRICT;

CREATE UNIQUE INDEX integration_authorization_revisions_one_active
ON integration_authorization_revisions (integration)
WHERE state = 'active';

CREATE UNIQUE INDEX integration_authorization_revisions_one_revoking
ON integration_authorization_revisions (integration)
WHERE state = 'revoking';

CREATE INDEX integration_authorization_revisions_recent
ON integration_authorization_revisions (integration, authorization_revision DESC);

CREATE TABLE integration_authorization_permits (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  permit_id TEXT UNIQUE NOT NULL CHECK (
    length(permit_id) BETWEEN 1 AND 128 AND
    permit_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  integration TEXT NOT NULL CHECK (integration = 'codex'),
  authorization_revision INTEGER NOT NULL
    REFERENCES integration_authorization_revisions(authorization_revision)
    ON DELETE RESTRICT,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('codex-probe', 'codex-session')),
  scope_command_id TEXT NOT NULL CHECK (
    length(scope_command_id) BETWEEN 1 AND 128 AND
    scope_command_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  scope_session_id TEXT CHECK (
    scope_session_id IS NULL OR
    (length(scope_session_id) BETWEEN 1 AND 128 AND
      scope_session_id NOT GLOB '*[^A-Za-z0-9._:-]*')
  ),
  executable_sha256 TEXT NOT NULL CHECK (
    length(executable_sha256) = 64 AND executable_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  adapter_version TEXT NOT NULL CHECK (
    length(adapter_version) BETWEEN 1 AND 128 AND
    adapter_version NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  sandbox_policy_revision TEXT NOT NULL CHECK (
    length(sandbox_policy_revision) BETWEEN 1 AND 128 AND
    sandbox_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  vouch_policy_revision TEXT NOT NULL CHECK (
    length(vouch_policy_revision) BETWEEN 1 AND 128 AND
    vouch_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  fence_id TEXT NOT NULL CHECK (
    length(fence_id) BETWEEN 1 AND 128 AND
    fence_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  state TEXT NOT NULL CHECK (
    state IN ('issued', 'dispatching', 'started', 'terminal')
  ),
  issued_at TEXT NOT NULL,
  issued_at_ms INTEGER NOT NULL CHECK (issued_at_ms >= 0),
  expires_at TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms = issued_at_ms + 2000),
  dispatching_at TEXT,
  dispatching_at_ms INTEGER,
  started_at TEXT,
  started_at_ms INTEGER,
  terminal_at TEXT,
  terminal_at_ms INTEGER,
  terminal_reason TEXT CHECK (
    terminal_reason IS NULL OR
    terminal_reason IN (
      'cleanup_unknown',
      'completed',
      'expired',
      'failed',
      'revoked_after_start',
      'revoked_before_start',
      'stale_policy',
      'stale_revision'
    )
  ),
  process_tree_id TEXT CHECK (
    process_tree_id IS NULL OR
    (length(process_tree_id) BETWEEN 1 AND 128 AND
      process_tree_id NOT GLOB '*[^A-Za-z0-9._:-]*')
  ),
  CHECK (
    (state = 'issued' AND dispatching_at IS NULL AND dispatching_at_ms IS NULL AND
      started_at IS NULL AND started_at_ms IS NULL AND
      terminal_at IS NULL AND terminal_at_ms IS NULL AND
      terminal_reason IS NULL AND process_tree_id IS NULL) OR
    (state = 'dispatching' AND dispatching_at IS NOT NULL AND
      dispatching_at_ms IS NOT NULL AND dispatching_at_ms >= issued_at_ms AND
      started_at IS NULL AND started_at_ms IS NULL AND
      terminal_at IS NULL AND terminal_at_ms IS NULL AND
      terminal_reason IS NULL AND process_tree_id IS NULL) OR
    (state = 'started' AND dispatching_at IS NOT NULL AND
      dispatching_at_ms IS NOT NULL AND dispatching_at_ms >= issued_at_ms AND
      started_at IS NOT NULL AND started_at_ms IS NOT NULL AND
      started_at_ms >= dispatching_at_ms AND terminal_at IS NULL AND
      terminal_at_ms IS NULL AND terminal_reason IS NULL AND
      process_tree_id IS NOT NULL) OR
    (state = 'terminal' AND terminal_at IS NOT NULL AND
      terminal_at_ms IS NOT NULL AND terminal_reason IS NOT NULL AND
      terminal_at_ms >= COALESCE(started_at_ms, dispatching_at_ms, issued_at_ms) AND
      ((dispatching_at IS NULL AND dispatching_at_ms IS NULL) OR
        (dispatching_at IS NOT NULL AND dispatching_at_ms IS NOT NULL AND
          dispatching_at_ms >= issued_at_ms)) AND
      ((started_at IS NULL AND started_at_ms IS NULL AND process_tree_id IS NULL) OR
        (started_at IS NOT NULL AND started_at_ms IS NOT NULL AND
          started_at_ms >= COALESCE(dispatching_at_ms, issued_at_ms) AND
          process_tree_id IS NOT NULL)))
  )
) STRICT;

CREATE INDEX integration_authorization_permits_unsettled
ON integration_authorization_permits (
  authorization_revision, state, expires_at_ms, sequence
);

CREATE INDEX integration_authorization_permits_terminal_retention
ON integration_authorization_permits (
  integration, state, terminal_at_ms, sequence
);

CREATE TABLE integration_authorization_permit_rollups (
  integration TEXT NOT NULL CHECK (integration = 'codex'),
  authorization_revision INTEGER NOT NULL
    REFERENCES integration_authorization_revisions(authorization_revision)
    ON DELETE RESTRICT,
  terminal_reason TEXT NOT NULL CHECK (
    terminal_reason IN (
      'cleanup_unknown',
      'completed',
      'expired',
      'failed',
      'revoked_after_start',
      'revoked_before_start',
      'stale_policy',
      'stale_revision'
    )
  ),
  count INTEGER NOT NULL CHECK (count >= 1),
  PRIMARY KEY (integration, authorization_revision, terminal_reason)
) STRICT, WITHOUT ROWID;

CREATE TABLE integration_authorization_command_replays (
  command_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(command_id) BETWEEN 1 AND 128 AND
    command_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  method TEXT NOT NULL CHECK (
    method IN (
      'integration.apply.codex',
      'integration.permit.dispatch',
      'integration.permit.issue',
      'integration.permit.settle',
      'integration.permit.start',
      'integration.plan.codex',
      'integration.remove.codex',
      'integration.remove.settle.codex'
    )
  ),
  request_digest TEXT NOT NULL CHECK (
    length(request_digest) BETWEEN 1 AND 128 AND
    request_digest NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER integration_authorization_plans_immutable_update
BEFORE UPDATE ON integration_authorization_plans
BEGIN
  SELECT RAISE(ABORT, 'integration authorization plans are immutable');
END;

CREATE TRIGGER integration_authorization_plans_immutable_delete
BEFORE DELETE ON integration_authorization_plans
BEGIN
  SELECT RAISE(ABORT, 'integration authorization plans are immutable');
END;

CREATE TRIGGER integration_authorization_permit_unsettled_limit_insert
BEFORE INSERT ON integration_authorization_permits
WHEN NEW.state IN ('issued', 'dispatching', 'started')
BEGIN
  SELECT CASE
    WHEN (
      SELECT COUNT(*)
      FROM integration_authorization_permits
      WHERE authorization_revision = NEW.authorization_revision
        AND state IN ('issued', 'dispatching', 'started')
    ) >= 8
    THEN RAISE(ABORT, 'integration authorization permit saturation')
  END;
END;
`;
