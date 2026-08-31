export const migrationTwentySql = `
CREATE UNIQUE INDEX execution_instances_placement_identity
ON execution_instances(instance_id, workspace_id, profile_id, revision);

CREATE UNIQUE INDEX execution_profiles_revision_identity
ON execution_profiles(profile_id, revision);

CREATE UNIQUE INDEX execution_policies_revision_identity
ON execution_placement_policies(policy_id, revision);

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
  revision INTEGER NOT NULL CHECK (revision = 1),
  fencing_epoch INTEGER NOT NULL CHECK (fencing_epoch = 1),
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

CREATE UNIQUE INDEX execution_placements_one_session
ON execution_placements(session_id) WHERE placement_kind = 'session';

CREATE UNIQUE INDEX execution_placements_one_attempt
ON execution_placements(attempt_id) WHERE placement_kind = 'attempt';

CREATE INDEX execution_placements_workspace_sequence
ON execution_placements(workspace_id, sequence);

CREATE TRIGGER execution_placements_immutable_update
BEFORE UPDATE ON execution_placements
BEGIN
  SELECT RAISE(ABORT, 'Execution Placements are immutable in schema v20');
END;

CREATE TRIGGER execution_placements_immutable_delete
BEFORE DELETE ON execution_placements
BEGIN
  SELECT RAISE(ABORT, 'Execution Placements are retained in schema v20');
END;
`;
