export const migrationTwentyTwoSql = `
ALTER TABLE execution_placements RENAME TO execution_placements_v21;
DROP INDEX IF EXISTS execution_placements_one_session;
DROP INDEX IF EXISTS execution_placements_one_attempt;
DROP INDEX IF EXISTS execution_placements_workspace_sequence;
DROP TRIGGER IF EXISTS execution_placements_immutable_update;
DROP TRIGGER IF EXISTS execution_placements_immutable_delete;

CREATE TABLE execution_placements (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  placement_id TEXT UNIQUE NOT NULL,
  placement_kind TEXT NOT NULL CHECK (placement_kind IN ('session', 'attempt')),
  session_id TEXT,
  session_revision INTEGER,
  run_id TEXT,
  task_id TEXT,
  attempt_id TEXT,
  attempt_revision INTEGER,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  instance_id TEXT UNIQUE NOT NULL,
  instance_revision INTEGER NOT NULL CHECK (instance_revision >= 1),
  profile_id TEXT NOT NULL,
  profile_revision INTEGER NOT NULL CHECK (profile_revision >= 1),
  selection_kind TEXT NOT NULL CHECK (selection_kind IN ('profile', 'policy')),
  selection_source TEXT NOT NULL CHECK (selection_source IN ('node-default', 'workspace')),
  selection_id TEXT NOT NULL,
  selection_revision INTEGER NOT NULL CHECK (selection_revision >= 1),
  policy_id TEXT,
  policy_revision INTEGER,
  state TEXT NOT NULL CHECK (state = 'current'),
  authority_status TEXT NOT NULL CHECK (authority_status = 'unavailable'),
  authority_reason TEXT NOT NULL CHECK (authority_reason = 'local_provider_unbound'),
  lease_status TEXT NOT NULL CHECK (lease_status = 'unavailable'),
  lease_unavailable_reason TEXT NOT NULL CHECK (
    lease_unavailable_reason = 'worker_lease_unimplemented'
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  fencing_epoch INTEGER NOT NULL CHECK (fencing_epoch >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (placement_kind = 'session' AND session_id IS NOT NULL AND session_revision >= 1
      AND run_id IS NULL AND task_id IS NULL AND attempt_id IS NULL
      AND attempt_revision IS NULL) OR
    (placement_kind = 'attempt' AND session_id IS NULL AND session_revision IS NULL
      AND run_id IS NOT NULL AND task_id IS NOT NULL AND attempt_id IS NOT NULL
      AND attempt_revision >= 1)
  ),
  CHECK (
    (selection_kind = 'profile' AND selection_source = 'workspace'
      AND selection_id = profile_id AND selection_revision = profile_revision
      AND policy_id IS NULL AND policy_revision IS NULL) OR
    (selection_kind = 'policy' AND selection_id = policy_id
      AND selection_revision = policy_revision
      AND policy_id IS NOT NULL AND policy_revision >= 1)
  ),
  FOREIGN KEY (session_id, workspace_id)
    REFERENCES sessions(session_id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, workspace_id)
    REFERENCES orchestration_runs(run_id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, task_id, attempt_id)
    REFERENCES orchestration_attempts(run_id, task_id, attempt_id) ON DELETE RESTRICT,
  FOREIGN KEY (instance_id, workspace_id, profile_id, instance_revision)
    REFERENCES execution_instances(instance_id, workspace_id, profile_id, revision)
    ON DELETE RESTRICT,
  FOREIGN KEY (profile_id, profile_revision)
    REFERENCES execution_profiles(profile_id, revision) ON DELETE RESTRICT,
  FOREIGN KEY (policy_id, policy_revision)
    REFERENCES execution_placement_policies(policy_id, revision) ON DELETE RESTRICT,
  FOREIGN KEY (policy_id, profile_id)
    REFERENCES execution_placement_policy_profiles(policy_id, profile_id)
    ON DELETE RESTRICT
) STRICT;

INSERT INTO execution_placements(
  sequence, placement_id, placement_kind, session_id, session_revision, run_id,
  task_id, attempt_id, attempt_revision, workspace_id, workspace_revision,
  instance_id, instance_revision, profile_id, profile_revision, selection_kind,
  selection_source, selection_id, selection_revision, policy_id, policy_revision,
  state, authority_status, authority_reason, lease_status,
  lease_unavailable_reason, revision, fencing_epoch, created_at, updated_at
)
SELECT sequence, placement_id, placement_kind, session_id, session_revision,
  run_id, task_id, attempt_id, attempt_revision, workspace_id,
  workspace_revision, instance_id, instance_revision, profile_id,
  profile_revision, selection_kind, selection_source, selection_id,
  selection_revision, policy_id, policy_revision, state, authority_status,
  authority_reason, lease_status, lease_unavailable_reason, revision,
  fencing_epoch, created_at, updated_at
FROM execution_placements_v21;

CREATE UNIQUE INDEX execution_placements_one_session
ON execution_placements(session_id) WHERE placement_kind = 'session';

CREATE UNIQUE INDEX execution_placements_one_attempt
ON execution_placements(attempt_id) WHERE placement_kind = 'attempt';

CREATE INDEX execution_placements_workspace_sequence
ON execution_placements(workspace_id, sequence);

CREATE TRIGGER execution_placements_immutable_update
BEFORE UPDATE ON execution_placements
WHEN NOT (
  NEW.revision = OLD.revision + 1 AND
  NEW.fencing_epoch = OLD.fencing_epoch + 1 AND
  NEW.instance_id = OLD.instance_id AND
  NEW.placement_id = OLD.placement_id AND
  NEW.workspace_id = OLD.workspace_id
)
BEGIN
  SELECT RAISE(ABORT, 'Execution Placements are immutable except fence cutover');
END;

CREATE TRIGGER execution_placements_immutable_delete
BEFORE DELETE ON execution_placements
BEGIN
  SELECT RAISE(ABORT, 'Execution Placements are retained after schema v22');
END;

DROP TABLE execution_placements_v21;

CREATE TABLE execution_relocation_operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  relocation_id TEXT UNIQUE NOT NULL,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id)
    ON DELETE RESTRICT,
  source_instance_id TEXT NOT NULL REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  target_instance_id TEXT REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  target_profile_id TEXT NOT NULL CHECK (
    target_profile_id = 'execution_profile_local_host'
  ),
  plan_id TEXT NOT NULL,
  plan_digest TEXT NOT NULL CHECK (plan_digest GLOB 'sha256:[0-9a-f][0-9a-f]*'),
  expected_session_revision INTEGER NOT NULL CHECK (
    expected_session_revision >= 1
  ),
  expected_placement_revision INTEGER NOT NULL CHECK (
    expected_placement_revision >= 1
  ),
  expected_fencing_epoch INTEGER NOT NULL CHECK (expected_fencing_epoch >= 1),
  checkpoint_id TEXT,
  phase TEXT NOT NULL CHECK (
    phase IN (
      'prepared', 'creating_standby', 'checkpointing', 'cutover_committed',
      'draining_source', 'completed', 'failed', 'outcome_unknown'
    )
  ),
  state TEXT NOT NULL CHECK (
    state IN (
      'prepared', 'dispatching', 'succeeded', 'failed', 'outcome_unknown'
    )
  ),
  cleanup_state TEXT NOT NULL CHECK (
    cleanup_state IN ('pending', 'clean', 'unknown')
  ),
  failure_reason TEXT CHECK (
    failure_reason IN (
      'runtime_bound', 'session_not_idle', 'source_dirty',
      'source_placement_missing', 'target_profile_unsupported', 'turn_active'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id, workspace_id)
    REFERENCES sessions(session_id, workspace_id) ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX execution_relocation_one_inflight_session
ON execution_relocation_operations(session_id)
WHERE state IN ('prepared', 'dispatching');

CREATE TABLE execution_relocation_checkpoints (
  checkpoint_id TEXT PRIMARY KEY NOT NULL,
  relocation_id TEXT UNIQUE NOT NULL
    REFERENCES execution_relocation_operations(relocation_id)
    ON DELETE RESTRICT,
  source_instance_id TEXT NOT NULL,
  target_instance_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  source_revision TEXT NOT NULL CHECK (
    length(source_revision) IN (40, 64) AND
    source_revision NOT GLOB '*[^0-9a-f]*'
  ),
  content_digest TEXT NOT NULL CHECK (
    content_digest GLOB 'sha256:[0-9a-f][0-9a-f]*'
  ),
  byte_length INTEGER NOT NULL CHECK (
    byte_length >= 0 AND byte_length <= 1048576
  ),
  created_at TEXT NOT NULL
) STRICT;
`;
