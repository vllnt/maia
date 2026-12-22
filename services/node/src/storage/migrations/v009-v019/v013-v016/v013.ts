export const migrationThirteenSql = `
CREATE TABLE pi_rpc_artifact_manifests (
  closure_sha256 TEXT PRIMARY KEY NOT NULL CHECK (
    length(closure_sha256) = 64 AND closure_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  package_root_path TEXT NOT NULL CHECK (
    length(package_root_path) BETWEEN 1 AND 4096 AND
    substr(package_root_path, 1, 1) = '/'
  ),
  package_root_device INTEGER NOT NULL CHECK (package_root_device >= 0),
  package_root_inode INTEGER NOT NULL CHECK (package_root_inode >= 0),
  package_name TEXT NOT NULL CHECK (length(package_name) BETWEEN 1 AND 214),
  package_version TEXT NOT NULL CHECK (length(package_version) BETWEEN 1 AND 128),
  package_manifest_sha256 TEXT NOT NULL CHECK (
    length(package_manifest_sha256) = 64 AND
    package_manifest_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  excluded_bin_entry_count INTEGER NOT NULL CHECK (
    excluded_bin_entry_count BETWEEN 0 AND 256
  ),
  file_count INTEGER NOT NULL CHECK (file_count BETWEEN 1 AND 16384),
  total_bytes INTEGER NOT NULL CHECK (total_bytes BETWEEN 1 AND 268435456),
  manifest_bytes INTEGER NOT NULL CHECK (manifest_bytes BETWEEN 1 AND 8388608),
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE pi_rpc_artifact_manifest_entries (
  closure_sha256 TEXT NOT NULL
    REFERENCES pi_rpc_artifact_manifests(closure_sha256) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 16383),
  relative_path TEXT NOT NULL CHECK (
    length(relative_path) BETWEEN 1 AND 4096 AND
    substr(relative_path, 1, 1) <> '/' AND
    relative_path <> '..' AND
    relative_path NOT LIKE '../%' AND
    relative_path NOT LIKE '%/../%' AND
    instr(relative_path, char(0)) = 0 AND
    instr(relative_path, char(92)) = 0
  ),
  byte_count INTEGER NOT NULL CHECK (byte_count BETWEEN 0 AND 16777216),
  sha256 TEXT NOT NULL CHECK (
    length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  executable INTEGER NOT NULL CHECK (executable IN (0, 1)),
  PRIMARY KEY (closure_sha256, ordinal),
  UNIQUE (closure_sha256, relative_path)
) STRICT, WITHOUT ROWID;

CREATE TABLE pi_rpc_authorization_plans (
  plan_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(plan_id) BETWEEN 1 AND 128 AND
    plan_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  integration TEXT NOT NULL CHECK (integration = 'pi-rpc'),
  target_adapter TEXT NOT NULL CHECK (target_adapter = 'pi-rpc'),
  interpreter_path TEXT NOT NULL CHECK (
    length(interpreter_path) BETWEEN 1 AND 4096 AND
    substr(interpreter_path, 1, 1) = '/'
  ),
  interpreter_device INTEGER NOT NULL CHECK (interpreter_device >= 0),
  interpreter_inode INTEGER NOT NULL CHECK (interpreter_inode >= 0),
  interpreter_size_bytes INTEGER NOT NULL CHECK (
    interpreter_size_bytes BETWEEN 1 AND 268435456
  ),
  interpreter_sha256 TEXT NOT NULL CHECK (
    length(interpreter_sha256) = 64 AND
    interpreter_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  interpreter_architecture TEXT NOT NULL CHECK (
    interpreter_architecture IN ('arm64', 'x64')
  ),
  interpreter_version TEXT NOT NULL CHECK (interpreter_version = '24.19.0'),
  entry_path TEXT NOT NULL CHECK (
    length(entry_path) BETWEEN 1 AND 4096 AND substr(entry_path, 1, 1) = '/'
  ),
  entry_device INTEGER NOT NULL CHECK (entry_device >= 0),
  entry_inode INTEGER NOT NULL CHECK (entry_inode >= 0),
  entry_size_bytes INTEGER NOT NULL CHECK (
    entry_size_bytes BETWEEN 1 AND 16777216
  ),
  entry_sha256 TEXT NOT NULL CHECK (
    length(entry_sha256) = 64 AND entry_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  package_root_path TEXT NOT NULL CHECK (
    length(package_root_path) BETWEEN 1 AND 4096 AND
    substr(package_root_path, 1, 1) = '/'
  ),
  package_root_device INTEGER NOT NULL CHECK (package_root_device >= 0),
  package_root_inode INTEGER NOT NULL CHECK (package_root_inode >= 0),
  closure_sha256 TEXT NOT NULL
    REFERENCES pi_rpc_artifact_manifests(closure_sha256) ON DELETE RESTRICT,
  adapter_version TEXT NOT NULL CHECK (
    length(adapter_version) BETWEEN 1 AND 128 AND
    adapter_version NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  owner_kinds_json TEXT NOT NULL CHECK (json_valid(owner_kinds_json)),
  conversation_policy_revision TEXT NOT NULL CHECK (
    length(conversation_policy_revision) BETWEEN 1 AND 128 AND
    conversation_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  vouch_policy_revision TEXT NOT NULL CHECK (
    length(vouch_policy_revision) BETWEEN 1 AND 128 AND
    vouch_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  plan_json TEXT NOT NULL CHECK (json_valid(plan_json)),
  plan_digest TEXT NOT NULL CHECK (
    length(plan_digest) = 64 AND plan_digest NOT GLOB '*[^a-f0-9]*'
  ),
  plan_bytes INTEGER NOT NULL CHECK (plan_bytes BETWEEN 1 AND 16384),
  created_at TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  expires_at TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms = created_at_ms + 300000)
) STRICT;

CREATE INDEX pi_rpc_authorization_plans_expiry
ON pi_rpc_authorization_plans (integration, expires_at_ms);

CREATE TABLE pi_rpc_authorization_revisions (
  authorization_revision INTEGER PRIMARY KEY AUTOINCREMENT,
  integration TEXT NOT NULL CHECK (integration = 'pi-rpc'),
  state TEXT NOT NULL CHECK (
    state IN ('active', 'replaced', 'revoking', 'revoked', 'cleanup_unknown')
  ),
  plan_id TEXT NOT NULL REFERENCES pi_rpc_authorization_plans(plan_id)
    ON DELETE RESTRICT,
  plan_digest TEXT NOT NULL CHECK (
    length(plan_digest) = 64 AND plan_digest NOT GLOB '*[^a-f0-9]*'
  ),
  interpreter_path TEXT NOT NULL CHECK (
    length(interpreter_path) BETWEEN 1 AND 4096 AND
    substr(interpreter_path, 1, 1) = '/'
  ),
  interpreter_device INTEGER NOT NULL CHECK (interpreter_device >= 0),
  interpreter_inode INTEGER NOT NULL CHECK (interpreter_inode >= 0),
  interpreter_size_bytes INTEGER NOT NULL CHECK (
    interpreter_size_bytes BETWEEN 1 AND 268435456
  ),
  interpreter_sha256 TEXT NOT NULL CHECK (
    length(interpreter_sha256) = 64 AND
    interpreter_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  interpreter_architecture TEXT NOT NULL CHECK (
    interpreter_architecture IN ('arm64', 'x64')
  ),
  entry_path TEXT NOT NULL CHECK (
    length(entry_path) BETWEEN 1 AND 4096 AND substr(entry_path, 1, 1) = '/'
  ),
  entry_device INTEGER NOT NULL CHECK (entry_device >= 0),
  entry_inode INTEGER NOT NULL CHECK (entry_inode >= 0),
  entry_size_bytes INTEGER NOT NULL CHECK (
    entry_size_bytes BETWEEN 1 AND 16777216
  ),
  entry_sha256 TEXT NOT NULL CHECK (
    length(entry_sha256) = 64 AND entry_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  package_root_path TEXT NOT NULL CHECK (
    length(package_root_path) BETWEEN 1 AND 4096 AND
    substr(package_root_path, 1, 1) = '/'
  ),
  package_root_device INTEGER NOT NULL CHECK (package_root_device >= 0),
  package_root_inode INTEGER NOT NULL CHECK (package_root_inode >= 0),
  closure_sha256 TEXT NOT NULL
    REFERENCES pi_rpc_artifact_manifests(closure_sha256) ON DELETE RESTRICT,
  adapter_version TEXT NOT NULL CHECK (
    length(adapter_version) BETWEEN 1 AND 128 AND
    adapter_version NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  owner_kinds_json TEXT NOT NULL CHECK (json_valid(owner_kinds_json)),
  conversation_policy_revision TEXT NOT NULL CHECK (
    length(conversation_policy_revision) BETWEEN 1 AND 128 AND
    conversation_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  vouch_policy_revision TEXT NOT NULL CHECK (
    length(vouch_policy_revision) BETWEEN 1 AND 128 AND
    vouch_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  replaced_by_revision INTEGER
    REFERENCES pi_rpc_authorization_revisions(authorization_revision)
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

CREATE UNIQUE INDEX pi_rpc_authorization_one_active
ON pi_rpc_authorization_revisions (integration) WHERE state = 'active';

CREATE UNIQUE INDEX pi_rpc_authorization_one_revoking
ON pi_rpc_authorization_revisions (integration) WHERE state = 'revoking';

CREATE TABLE pi_rpc_authorization_permits (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  permit_id TEXT UNIQUE NOT NULL CHECK (
    length(permit_id) BETWEEN 1 AND 128 AND
    permit_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  integration TEXT NOT NULL CHECK (integration = 'pi-rpc'),
  authorization_revision INTEGER NOT NULL
    REFERENCES pi_rpc_authorization_revisions(authorization_revision)
    ON DELETE RESTRICT,
  owner_kind TEXT NOT NULL CHECK (owner_kind = 'pi-rpc-probe'),
  scope_command_id TEXT NOT NULL CHECK (
    length(scope_command_id) BETWEEN 1 AND 128 AND
    scope_command_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  runtime_session_id TEXT NOT NULL CHECK (
    length(runtime_session_id) BETWEEN 1 AND 128 AND
    runtime_session_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  interpreter_sha256 TEXT NOT NULL CHECK (
    length(interpreter_sha256) = 64 AND
    interpreter_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  entry_sha256 TEXT NOT NULL CHECK (
    length(entry_sha256) = 64 AND entry_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  closure_sha256 TEXT NOT NULL CHECK (
    length(closure_sha256) = 64 AND closure_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  adapter_version TEXT NOT NULL CHECK (
    length(adapter_version) BETWEEN 1 AND 128 AND
    adapter_version NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  conversation_policy_revision TEXT NOT NULL CHECK (
    length(conversation_policy_revision) BETWEEN 1 AND 128 AND
    conversation_policy_revision NOT GLOB '*[^A-Za-z0-9._:-]*'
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
    terminal_reason IS NULL OR terminal_reason IN (
      'cleanup_unknown', 'completed', 'expired', 'failed',
      'revoked_after_start', 'revoked_before_start', 'stale_policy',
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
      started_at IS NULL AND started_at_ms IS NULL AND terminal_at IS NULL AND
      terminal_at_ms IS NULL AND terminal_reason IS NULL AND
      process_tree_id IS NULL) OR
    (state = 'dispatching' AND dispatching_at IS NOT NULL AND
      dispatching_at_ms IS NOT NULL AND dispatching_at_ms >= issued_at_ms AND
      started_at IS NULL AND started_at_ms IS NULL AND terminal_at IS NULL AND
      terminal_at_ms IS NULL AND terminal_reason IS NULL AND
      process_tree_id IS NULL) OR
    (state = 'started' AND dispatching_at IS NOT NULL AND
      dispatching_at_ms IS NOT NULL AND started_at IS NOT NULL AND
      started_at_ms IS NOT NULL AND started_at_ms >= dispatching_at_ms AND
      terminal_at IS NULL AND terminal_at_ms IS NULL AND
      terminal_reason IS NULL AND process_tree_id IS NOT NULL) OR
    (state = 'terminal' AND terminal_at IS NOT NULL AND
      terminal_at_ms IS NOT NULL AND terminal_reason IS NOT NULL AND
      terminal_at_ms >= COALESCE(started_at_ms, dispatching_at_ms, issued_at_ms) AND
      ((dispatching_at IS NULL AND dispatching_at_ms IS NULL) OR
        (dispatching_at IS NOT NULL AND dispatching_at_ms IS NOT NULL)) AND
      ((started_at IS NULL AND started_at_ms IS NULL AND process_tree_id IS NULL) OR
        (started_at IS NOT NULL AND started_at_ms IS NOT NULL AND
          process_tree_id IS NOT NULL)))
  )
) STRICT;

CREATE INDEX pi_rpc_authorization_permits_unsettled
ON pi_rpc_authorization_permits (
  authorization_revision, state, expires_at_ms, sequence
);

CREATE TABLE pi_rpc_authorization_permit_rollups (
  authorization_revision INTEGER NOT NULL
    REFERENCES pi_rpc_authorization_revisions(authorization_revision)
    ON DELETE RESTRICT,
  terminal_reason TEXT NOT NULL CHECK (terminal_reason IN (
    'cleanup_unknown', 'completed', 'expired', 'failed',
    'revoked_after_start', 'revoked_before_start', 'stale_policy',
    'stale_revision'
  )),
  count INTEGER NOT NULL CHECK (count >= 1),
  PRIMARY KEY (authorization_revision, terminal_reason)
) STRICT, WITHOUT ROWID;

CREATE TABLE pi_rpc_authorization_command_replays (
  command_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(command_id) BETWEEN 1 AND 128 AND
    command_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  method TEXT NOT NULL CHECK (method IN (
    'integration.apply.pi-rpc', 'integration.permit.dispatch.pi-rpc',
    'integration.permit.issue.pi-rpc', 'integration.permit.settle.pi-rpc',
    'integration.permit.start.pi-rpc', 'integration.plan.pi-rpc',
    'integration.remove.pi-rpc', 'integration.remove.settle.pi-rpc'
  )),
  request_digest TEXT NOT NULL CHECK (
    length(request_digest) BETWEEN 1 AND 128 AND
    request_digest NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER pi_rpc_artifact_manifests_immutable_update
BEFORE UPDATE ON pi_rpc_artifact_manifests
BEGIN
  SELECT RAISE(ABORT, 'Pi RPC artifact manifests are immutable');
END;

CREATE TRIGGER pi_rpc_artifact_manifests_immutable_delete
BEFORE DELETE ON pi_rpc_artifact_manifests
BEGIN
  SELECT RAISE(ABORT, 'Pi RPC artifact manifests are immutable');
END;

CREATE TRIGGER pi_rpc_artifact_entries_immutable_update
BEFORE UPDATE ON pi_rpc_artifact_manifest_entries
BEGIN
  SELECT RAISE(ABORT, 'Pi RPC artifact manifest entries are immutable');
END;

CREATE TRIGGER pi_rpc_artifact_entries_immutable_delete
BEFORE DELETE ON pi_rpc_artifact_manifest_entries
BEGIN
  SELECT RAISE(ABORT, 'Pi RPC artifact manifest entries are immutable');
END;

CREATE TRIGGER pi_rpc_authorization_plans_immutable_update
BEFORE UPDATE ON pi_rpc_authorization_plans
BEGIN
  SELECT RAISE(ABORT, 'Pi RPC authorization plans are immutable');
END;

CREATE TRIGGER pi_rpc_authorization_plans_immutable_delete
BEFORE DELETE ON pi_rpc_authorization_plans
BEGIN
  SELECT RAISE(ABORT, 'Pi RPC authorization plans are immutable');
END;
`;
