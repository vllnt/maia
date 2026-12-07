import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX,
  MAX_ORCHESTRATION_MAILBOX_CONTENT_BYTES,
  MAX_ORCHESTRATION_MESSAGE_BODY_BYTES,
  MAX_ORCHESTRATION_MESSAGE_SUBJECT_BYTES,
  MAX_ORCHESTRATION_TASK_OBJECTIVE_BYTES,
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_RESPONSE_BYTES,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  makeStorageIncompatibleError,
} from "../../runtime/errors/index.js";
import {
  migrationEighteenSql,
  migrationElevenSql,
  migrationFifteenSql,
  migrationFourteenFreshSql,
  migrationFourteenSql,
  migrationNineSql,
  migrationNineteenSql,
  migrationSeventeenSql,
  migrationSixteenSql,
  migrationTenSql,
  migrationThirteenSql,
  migrationTwelveSql,
} from "../migrations/v009-v019/index.js";
import {
  migrationTwentyEightSql,
  migrationTwentyFiveSql,
  migrationTwentyFourSql,
  migrationTwentyNineSql,
  migrationTwentyOneSql,
  migrationTwentySevenSql,
  migrationTwentySixSql,
  migrationTwentySql,
  migrationTwentyThreeSql,
  migrationTwentyTwoSql,
} from "../migrations/v020-v029/index.js";
import {
  migrationThirtyEightSql,
  migrationThirtyFiveSql,
  migrationThirtyFourSql,
  migrationThirtyNineSql,
  migrationThirtyOneSql,
  migrationThirtySevenSql,
  migrationThirtySixSql,
  migrationThirtySql,
  migrationThirtyThreeSql,
  migrationThirtyTwoSql,
} from "../migrations/v030-v039/index.js";
import {
  migrationFortyEightSql,
  migrationFortyFiveSql,
  migrationFortyFourSql,
  migrationFortyNineSql,
  migrationFortyOneSql,
  migrationFortySevenSql,
  migrationFortySixSql,
  migrationFortySql,
  migrationFortyThreeSql,
  migrationFortyTwoSql,
} from "../migrations/v040-v049/index.js";
import {
  migrationFiftyEightSql,
  migrationFiftyFiveSql,
  migrationFiftyFourSql,
  migrationFiftyNineSql,
  migrationFiftyOneSql,
  migrationFiftySevenSql,
  migrationFiftySixSql,
  migrationFiftySql,
  migrationFiftyThreeSql,
  migrationFiftyTwoSql,
} from "../migrations/v050-v059/index.js";
import {
  migrationSixtyEightSql,
  migrationSixtyFiveSql,
  migrationSixtyFourSql,
  migrationSixtyNineSql,
  migrationSixtyOneSql,
  migrationSixtySevenSql,
  migrationSixtySixSql,
  migrationSixtySql,
  migrationSixtyThreeSql,
  migrationSixtyTwoSql,
  runEventJournalMigration,
} from "../migrations/v060-v069/index.js";
import {
  migrationSeventyEightSql,
  migrationSeventyFiveSql,
  migrationSeventyFourSql,
  migrationSeventyNineSql,
  migrationSeventyOneSql,
  migrationSeventySevenSql,
  migrationSeventySixSql,
  migrationSeventySql,
  migrationSeventyThreeSql,
  migrationSeventyTwoSql,
  runSessionActivityMigration,
} from "../migrations/v070-v079/index.js";
import {
  migrationEightyEightSql,
  migrationEightyFiveSql,
  migrationEightyFourSql,
  migrationEightyNineSql,
  migrationEightyOneSql,
  migrationEightySevenSql,
  migrationEightySixSql,
  migrationEightySql,
  migrationEightyThreeSql,
  migrationEightyTwoSql,
} from "../migrations/v080-v089/index.js";
import {
  migrationNinetyEightSql,
  migrationNinetyFiveSql,
  migrationNinetyFourSql,
  migrationNinetyNineSql,
  migrationNinetyOneSql,
  migrationNinetySevenSql,
  migrationNinetySixSql,
  migrationNinetySql,
  migrationNinetyThreeSql,
  migrationNinetyTwoSql,
} from "../migrations/v090-v099/index.js";
import {
  migrationOneHundredEightSql,
  migrationOneHundredFiveSql,
  migrationOneHundredFourSql,
  migrationOneHundredNineSql,
  migrationOneHundredOneSql,
  migrationOneHundredSevenSql,
  migrationOneHundredSixSql,
  migrationOneHundredSql,
  migrationOneHundredThreeSql,
  migrationOneHundredTwoSql,
} from "../migrations/v100-v109/index.js";
import {
  migrationOneHundredEighteenSql,
  migrationOneHundredElevenSql,
  migrationOneHundredFifteenSql,
  migrationOneHundredFourteenSql,
  migrationOneHundredNineteenSql,
  migrationOneHundredSeventeenSql,
  migrationOneHundredSixteenSql,
  migrationOneHundredTenSql,
  migrationOneHundredThirteenSql,
  migrationOneHundredTwelveSql,
} from "../migrations/v110-v119/index.js";
import {
  migrationOneHundredTwentyEightSql,
  migrationOneHundredTwentyFiveSql,
  migrationOneHundredTwentyFourSql,
  migrationOneHundredTwentyNineSql,
  migrationOneHundredTwentyOneSql,
  migrationOneHundredTwentySevenSql,
  migrationOneHundredTwentySixSql,
  migrationOneHundredTwentySql,
  migrationOneHundredTwentyThreeSql,
  migrationOneHundredTwentyTwoSql,
} from "../migrations/v120-v129/index.js";
import {
  migrationOneHundredThirtyEightSql,
  migrationOneHundredThirtyFiveSql,
  migrationOneHundredThirtyFourSql,
  migrationOneHundredThirtyNineSql,
  migrationOneHundredThirtyOneSql,
  migrationOneHundredThirtySevenSql,
  migrationOneHundredThirtySixSql,
  migrationOneHundredThirtySql,
  migrationOneHundredThirtyThreeSql,
  migrationOneHundredThirtyTwoSql,
} from "../migrations/v130-v139/index.js";
import {
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySql,
  migrationOneHundredFortyTwoSql,
} from "../migrations/v140-v149/index.js";

import { sqlitePolicy } from "./policy.js";

const migrationOneSql = `
CREATE TABLE command_receipts (
  command_id TEXT PRIMARY KEY NOT NULL,
  receipt_id TEXT UNIQUE NOT NULL,
  method TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  event_cursor INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE aggregate_revisions (
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  PRIMARY KEY (aggregate_type, aggregate_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE domain_events (
  global_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_sequence INTEGER NOT NULL CHECK (aggregate_sequence > 0),
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  recorded_at TEXT NOT NULL,
  command_id TEXT NOT NULL REFERENCES command_receipts(command_id),
  UNIQUE (aggregate_type, aggregate_id, aggregate_sequence)
) STRICT;

CREATE INDEX domain_events_aggregate_sequence
ON domain_events (aggregate_type, aggregate_id, aggregate_sequence);
`;

const migrationTwoSql = `
CREATE TABLE configuration_snapshots (
  snapshot_id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'project')),
  scope_id TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  resolved_json TEXT NOT NULL CHECK (json_valid(resolved_json)),
  provenance_json TEXT NOT NULL CHECK (json_valid(provenance_json)),
  created_at TEXT NOT NULL,
  UNIQUE (scope, scope_id, content_digest)
) STRICT;
`;

const migrationThreeSql = `
ALTER TABLE command_receipts
ADD COLUMN actor_id TEXT NOT NULL DEFAULT '!maia:v3:unresolved!';

ALTER TABLE command_receipts
ADD COLUMN target_type TEXT NOT NULL DEFAULT '!maia:v3:unresolved!';

ALTER TABLE command_receipts
ADD COLUMN target_id TEXT NOT NULL DEFAULT '!maia:v3:unresolved!';

UPDATE command_receipts
SET actor_id = 'actor_local_user',
target_type = COALESCE(
  (SELECT aggregate_type FROM domain_events
   WHERE domain_events.command_id = command_receipts.command_id),
  target_type
),
target_id = COALESCE(
  (SELECT aggregate_id FROM domain_events
   WHERE domain_events.command_id = command_receipts.command_id),
  target_id
);

CREATE TABLE migration_three_identity_guard (
  invalid INTEGER NOT NULL CHECK (invalid = 0)
) STRICT;

INSERT INTO migration_three_identity_guard(invalid)
SELECT 1 FROM command_receipts
WHERE actor_id = '!maia:v3:unresolved!'
  OR target_type = '!maia:v3:unresolved!'
  OR target_id = '!maia:v3:unresolved!'
LIMIT 1;

DROP TABLE migration_three_identity_guard;

CREATE TRIGGER command_receipts_require_identity
BEFORE INSERT ON command_receipts
WHEN NEW.actor_id = '!maia:v3:unresolved!'
  OR NEW.target_type = '!maia:v3:unresolved!'
  OR NEW.target_id = '!maia:v3:unresolved!'
BEGIN
  SELECT RAISE(ABORT, 'command receipt identity is required');
END;

CREATE TABLE projects (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE repositories (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id TEXT UNIQUE NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  location_id TEXT UNIQUE NOT NULL,
  root_path TEXT NOT NULL,
  root_path_key TEXT UNIQUE NOT NULL,
  root_device TEXT NOT NULL,
  root_inode TEXT NOT NULL,
  git_common_directory TEXT NOT NULL,
  git_common_directory_key TEXT UNIQUE NOT NULL,
  git_common_device TEXT NOT NULL,
  git_common_inode TEXT NOT NULL,
  vcs TEXT NOT NULL CHECK (vcs = 'git'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX repositories_project_sequence
ON repositories (project_id, sequence);

CREATE UNIQUE INDEX repositories_root_identity
ON repositories (root_device, root_inode);

CREATE UNIQUE INDEX repositories_git_common_identity
ON repositories (git_common_device, git_common_inode);

CREATE TABLE workspaces (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT UNIQUE NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('local-main', 'git-worktree')),
  state TEXT NOT NULL CHECK (state IN ('provisioning', 'ready', 'removing', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX workspaces_project_sequence
ON workspaces (project_id, sequence);

CREATE TABLE workspace_checkouts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  checkout_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(repository_id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('primary', 'attached')),
  location_id TEXT UNIQUE NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT UNIQUE NOT NULL,
  checkout_mode TEXT NOT NULL CHECK (checkout_mode IN ('canonical', 'git-worktree')),
  branch TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  head_revision TEXT NOT NULL,
  dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)),
  ownership_kind TEXT NOT NULL CHECK (ownership_kind IN ('canonical', 'imported', 'maia-created')),
  cleanup_policy TEXT NOT NULL CHECK (cleanup_policy IN ('never', 'unregister-only', 'plan-required')),
  creation_receipt_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('provisioning', 'ready', 'removing', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (ownership_kind = 'canonical' AND cleanup_policy = 'never' AND creation_receipt_id IS NULL) OR
    (ownership_kind = 'imported' AND cleanup_policy = 'unregister-only' AND creation_receipt_id IS NULL) OR
    (ownership_kind = 'maia-created' AND cleanup_policy = 'plan-required' AND creation_receipt_id IS NOT NULL)
  ),
  UNIQUE (workspace_id, repository_id)
) STRICT;

CREATE INDEX workspace_checkouts_workspace_sequence
ON workspace_checkouts (workspace_id, sequence);

CREATE UNIQUE INDEX workspace_checkouts_one_primary
ON workspace_checkouts (workspace_id) WHERE role = 'primary';

CREATE INDEX workspace_checkouts_repository
ON workspace_checkouts (repository_id, sequence);
`;

const migrationFourSql = `
CREATE TABLE sessions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  runtime TEXT NOT NULL CHECK (runtime = 'codex'),
  state TEXT NOT NULL CHECK (
    state IN (
      'idle', 'starting', 'running', 'waiting-approval', 'interrupted',
      'recovering', 'stopping', 'stopped', 'failed'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX sessions_workspace_sequence
ON sessions (workspace_id, sequence);
`;

const migrationFiveSql = `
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

const migrationSixSql = `
CREATE TABLE session_turns (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT UNIQUE NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  state TEXT NOT NULL CHECK (
    state IN (
      'queued', 'dispatching', 'running', 'completed', 'failed',
      'outcome-unknown', 'interrupted'
    )
  ),
  input_text TEXT NOT NULL CHECK (
    length(CAST(input_text AS BLOB)) BETWEEN 1 AND ${String(MAX_TURN_INPUT_BYTES)}
  ),
  runtime_turn_id TEXT,
  response_text TEXT,
  token_usage_json TEXT CHECK (
    token_usage_json IS NULL OR json_valid(token_usage_json)
  ),
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'approval_required', 'output_limit_exceeded', 'protocol_invalid',
      'repository_changed', 'runtime_exited', 'runtime_failed',
      'turn_deadline_exceeded', 'turn_rejected'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  session_revision INTEGER NOT NULL CHECK (session_revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('queued', 'dispatching') AND runtime_turn_id IS NULL AND
      response_text IS NULL AND token_usage_json IS NULL AND
      failure_reason IS NULL) OR
    (state = 'running' AND runtime_turn_id IS NOT NULL AND
      response_text IS NULL AND token_usage_json IS NULL AND
      failure_reason IS NULL) OR
    (state = 'completed' AND runtime_turn_id IS NOT NULL AND
      response_text IS NOT NULL AND
      length(CAST(response_text AS BLOB)) <= ${String(MAX_TURN_RESPONSE_BYTES)} AND
      failure_reason IS NULL) OR
    (state = 'failed' AND response_text IS NULL AND
      token_usage_json IS NULL AND failure_reason IS NOT NULL AND
      failure_reason IN (
        'approval_required', 'repository_changed', 'runtime_failed',
        'turn_rejected'
      )) OR
    (state = 'outcome-unknown' AND response_text IS NULL AND
      token_usage_json IS NULL AND failure_reason IS NOT NULL AND
      failure_reason IN (
        'output_limit_exceeded', 'protocol_invalid', 'runtime_exited',
        'turn_deadline_exceeded'
      )) OR
    (state = 'interrupted' AND runtime_turn_id IS NOT NULL AND
      response_text IS NULL AND token_usage_json IS NULL AND
      failure_reason IS NULL)
  )
) STRICT;

CREATE INDEX session_turns_session_sequence
ON session_turns (session_id, sequence);

CREATE INDEX session_turns_state_sequence
ON session_turns (state, sequence);

CREATE UNIQUE INDEX session_turns_one_active_per_session
ON session_turns (session_id) WHERE state IN ('dispatching', 'running');
`;

const migrationSevenSql = `
CREATE TABLE terminals (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  terminal_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  platform TEXT NOT NULL CHECK (platform IN ('darwin', 'linux', 'win32', 'other')),
  unavailability_code TEXT NOT NULL CHECK (
    unavailability_code IN (
      'platform_unsupported', 'terminal_containment_unsupported'
    )
  ),
  state TEXT NOT NULL CHECK (state = 'unavailable'),
  revision INTEGER NOT NULL CHECK (revision = 1),
  chunk_head INTEGER NOT NULL CHECK (chunk_head = 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (platform IN ('darwin', 'linux') AND
      unavailability_code = 'terminal_containment_unsupported') OR
    (platform IN ('win32', 'other') AND
      unavailability_code = 'platform_unsupported')
  )
) STRICT;

CREATE INDEX terminals_workspace_sequence
ON terminals (workspace_id, sequence);
`;

const migrationEightSql = `
CREATE UNIQUE INDEX terminals_workspace_terminal_identity
ON terminals (workspace_id, terminal_id);

CREATE TABLE orchestration_runs (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  terminal_id TEXT NOT NULL REFERENCES terminals(terminal_id) ON DELETE RESTRICT,
  root_task_id TEXT NOT NULL,
  dispatch_task_id TEXT NOT NULL,
  coordinator_actor_id TEXT NOT NULL CHECK (coordinator_actor_id = 'actor_local_user'),
  coordinator_epoch INTEGER NOT NULL CHECK (coordinator_epoch = 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'waiting-question', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  message_content_bytes INTEGER NOT NULL DEFAULT 0 CHECK (
    message_content_bytes BETWEEN 0 AND 8388608
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, workspace_id),
  UNIQUE (run_id, terminal_id),
  FOREIGN KEY (workspace_id, terminal_id)
    REFERENCES terminals(workspace_id, terminal_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, root_task_id)
    REFERENCES orchestration_tasks(run_id, task_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (run_id, dispatch_task_id)
    REFERENCES orchestration_tasks(run_id, task_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE INDEX orchestration_runs_workspace_sequence
ON orchestration_runs (workspace_id, sequence);

CREATE TABLE orchestration_tasks (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  client_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  objective TEXT NOT NULL CHECK (
    length(CAST(objective AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_TASK_OBJECTIVE_BYTES)}
  ),
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'waiting-question', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, client_key),
  UNIQUE (run_id, task_id),
  UNIQUE (run_id, workspace_id, task_id),
  FOREIGN KEY (run_id, workspace_id)
    REFERENCES orchestration_runs(run_id, workspace_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX orchestration_tasks_run_sequence
ON orchestration_tasks (run_id, sequence);

CREATE TABLE orchestration_task_dependencies (
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL,
  dependency_task_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (run_id, task_id, dependency_task_id),
  UNIQUE (run_id, task_id, position),
  CHECK (task_id <> dependency_task_id),
  FOREIGN KEY (run_id, task_id)
    REFERENCES orchestration_tasks(run_id, task_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, dependency_task_id)
    REFERENCES orchestration_tasks(run_id, task_id) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;

CREATE TABLE orchestration_attempts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal = 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'waiting-question', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id),
  UNIQUE (run_id, task_id, ordinal),
  UNIQUE (run_id, task_id, attempt_id),
  FOREIGN KEY (run_id, task_id)
    REFERENCES orchestration_tasks(run_id, task_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE orchestration_dispatches (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  dispatch_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL,
  attempt_id TEXT UNIQUE NOT NULL,
  terminal_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'waiting-question', 'failed')),
  failure_code TEXT CHECK (
    failure_code IS NULL OR failure_code IN ('platform_unsupported', 'terminal_containment_unsupported')
  ),
  failure_platform TEXT CHECK (
    failure_platform IS NULL OR failure_platform IN ('darwin', 'linux', 'win32', 'other')
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('active', 'waiting-question') AND failure_code IS NULL AND failure_platform IS NULL) OR
    (state = 'failed' AND failure_code = 'terminal_containment_unsupported' AND
      failure_platform IN ('darwin', 'linux')) OR
    (state = 'failed' AND failure_code = 'platform_unsupported' AND
      failure_platform IN ('win32', 'other'))
  ),
  UNIQUE (run_id, dispatch_id),
  UNIQUE (run_id, task_id, attempt_id, dispatch_id),
  FOREIGN KEY (run_id, task_id, attempt_id)
    REFERENCES orchestration_attempts(run_id, task_id, attempt_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, terminal_id)
    REFERENCES orchestration_runs(run_id, terminal_id) ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX orchestration_dispatches_one_per_run
ON orchestration_dispatches (run_id);

CREATE TABLE orchestration_mailboxes (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  mailbox_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('run', 'dispatch')),
  owner_id TEXT NOT NULL,
  run_owner_id TEXT,
  dispatch_owner_id TEXT,
  head_sequence INTEGER NOT NULL DEFAULT 0 CHECK (head_sequence >= 0),
  delivery_count INTEGER NOT NULL DEFAULT 0 CHECK (
    delivery_count BETWEEN 0 AND ${String(MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX)}
  ),
  content_bytes INTEGER NOT NULL DEFAULT 0 CHECK (
    content_bytes BETWEEN 0 AND ${String(MAX_ORCHESTRATION_MAILBOX_CONTENT_BYTES)}
  ),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_kind, owner_id),
  UNIQUE (run_id, owner_kind),
  UNIQUE (run_id, owner_kind, owner_id, mailbox_id),
  CHECK (
    (owner_kind = 'run' AND owner_id = run_id AND run_owner_id = owner_id AND
      dispatch_owner_id IS NULL) OR
    (owner_kind = 'dispatch' AND run_owner_id IS NULL AND
      dispatch_owner_id = owner_id)
  ),
  FOREIGN KEY (run_owner_id)
    REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, dispatch_owner_id)
    REFERENCES orchestration_dispatches(run_id, dispatch_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE orchestration_messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  sender_kind TEXT NOT NULL CHECK (sender_kind = 'run-coordinator'),
  sender_run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  sender_actor_id TEXT NOT NULL CHECK (sender_actor_id = 'actor_local_user'),
  recipient_kind TEXT NOT NULL CHECK (recipient_kind IN ('run', 'dispatch')),
  recipient_id TEXT NOT NULL,
  recipient_mailbox_id TEXT NOT NULL,
  message_type TEXT NOT NULL CHECK (message_type IN ('dispatch', 'question', 'reply', 'dispatch-settled')),
  subject TEXT NOT NULL CHECK (
    length(CAST(subject AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_MESSAGE_SUBJECT_BYTES)}
  ),
  body TEXT NOT NULL CHECK (
    length(CAST(body AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_MESSAGE_BODY_BYTES)}
  ),
  question_id TEXT,
  content_bytes INTEGER NOT NULL CHECK (content_bytes > 0),
  content_digest TEXT NOT NULL CHECK (
    length(content_digest) = 64 AND content_digest NOT GLOB '*[^a-f0-9]*'
  ),
  created_at TEXT NOT NULL,
  CHECK (run_id = sender_run_id),
  UNIQUE (run_id, message_id),
  UNIQUE (
    run_id, message_id, question_id, message_type, recipient_kind, recipient_id
  ),
  UNIQUE (message_id, recipient_mailbox_id),
  FOREIGN KEY (run_id, recipient_kind, recipient_id, recipient_mailbox_id)
    REFERENCES orchestration_mailboxes(run_id, owner_kind, owner_id, mailbox_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (run_id, question_id)
    REFERENCES orchestration_questions(run_id, question_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE orchestration_deliveries (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id TEXT UNIQUE NOT NULL,
  mailbox_id TEXT NOT NULL REFERENCES orchestration_mailboxes(mailbox_id) ON DELETE RESTRICT,
  message_id TEXT UNIQUE NOT NULL,
  mailbox_sequence INTEGER NOT NULL CHECK (mailbox_sequence >= 1),
  state TEXT NOT NULL CHECK (state IN ('pending', 'acknowledged')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 65535),
  first_delivered_at TEXT,
  last_delivered_at TEXT,
  acknowledging_actor_id TEXT CHECK (
    acknowledging_actor_id IS NULL OR acknowledging_actor_id = 'actor_local_user'
  ),
  acknowledgement_command_id TEXT,
  acknowledged_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (mailbox_id, mailbox_sequence),
  CHECK (
    (state = 'pending' AND acknowledging_actor_id IS NULL AND
      acknowledgement_command_id IS NULL AND acknowledged_at IS NULL) OR
    (state = 'acknowledged' AND acknowledging_actor_id IS NOT NULL AND
      acknowledgement_command_id IS NOT NULL AND acknowledged_at IS NOT NULL)
  ),
  FOREIGN KEY (acknowledgement_command_id)
    REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (message_id, mailbox_id)
    REFERENCES orchestration_messages(message_id, recipient_mailbox_id)
    ON DELETE RESTRICT
) STRICT;

CREATE INDEX orchestration_deliveries_pending
ON orchestration_deliveries (mailbox_id, state, mailbox_sequence);

CREATE TABLE orchestration_questions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id TEXT UNIQUE NOT NULL,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(run_id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  dispatch_id TEXT NOT NULL,
  ask_message_id TEXT UNIQUE NOT NULL,
  ask_message_type TEXT NOT NULL DEFAULT 'question' CHECK (ask_message_type = 'question'),
  ask_recipient_kind TEXT NOT NULL DEFAULT 'run' CHECK (ask_recipient_kind = 'run'),
  ask_recipient_id TEXT NOT NULL,
  reply_message_id TEXT UNIQUE,
  reply_message_type TEXT CHECK (reply_message_type IS NULL OR reply_message_type = 'reply'),
  reply_recipient_kind TEXT CHECK (reply_recipient_kind IS NULL OR reply_recipient_kind = 'dispatch'),
  reply_recipient_id TEXT,
  subject TEXT NOT NULL CHECK (
    length(CAST(subject AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_MESSAGE_SUBJECT_BYTES)}
  ),
  body TEXT NOT NULL CHECK (
    length(CAST(body AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_MESSAGE_BODY_BYTES)}
  ),
  answer TEXT CHECK (
    answer IS NULL OR length(CAST(answer AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_MESSAGE_BODY_BYTES)}
  ),
  state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'cancelled')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, question_id),
  CHECK (ask_recipient_id = run_id),
  CHECK (
    (state = 'open' AND reply_message_id IS NULL AND reply_message_type IS NULL AND
      reply_recipient_kind IS NULL AND reply_recipient_id IS NULL AND answer IS NULL) OR
    (state = 'answered' AND reply_message_id IS NOT NULL AND
      reply_message_type = 'reply' AND reply_recipient_kind = 'dispatch' AND
      reply_recipient_id = dispatch_id AND answer IS NOT NULL) OR
    (state = 'cancelled' AND reply_message_id IS NULL AND reply_message_type IS NULL AND
      reply_recipient_kind IS NULL AND reply_recipient_id IS NULL AND answer IS NULL)
  ),
  FOREIGN KEY (run_id, task_id, attempt_id, dispatch_id)
    REFERENCES orchestration_dispatches(run_id, task_id, attempt_id, dispatch_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (
    run_id, ask_message_id, question_id, ask_message_type,
    ask_recipient_kind, ask_recipient_id
  ) REFERENCES orchestration_messages(
    run_id, message_id, question_id, message_type, recipient_kind, recipient_id
  ) ON DELETE RESTRICT,
  FOREIGN KEY (
    run_id, reply_message_id, question_id, reply_message_type,
    reply_recipient_kind, reply_recipient_id
  ) REFERENCES orchestration_messages(
    run_id, message_id, question_id, message_type, recipient_kind, recipient_id
  ) ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX orchestration_questions_one_open_dispatch
ON orchestration_questions (dispatch_id) WHERE state = 'open';
`;

type Migration = {
  readonly checksum: string;
  readonly name: string;
  /** Applies the SQL in place of a plain exec; a throw rolls the batch back. */
  readonly run?: (
    database: DatabaseSync,
    sql: string,
    appliedAt: string,
  ) => void;
  readonly sql: string;
  readonly version: number;
};

const migrationChecksum = (sql: string): string =>
  createHash("sha256").update(sql).digest("hex");

/** A migration that runs its SQL as written, under the checksum of that SQL. */
const migration = (version: number, name: string, sql: string): Migration => ({
  checksum: migrationChecksum(sql),
  name,
  sql,
  version,
});

const migrations: readonly Migration[] = [
  migration(1, "command-event-journal", migrationOneSql),
  migration(2, "configuration-snapshots", migrationTwoSql),
  migration(3, "project-workspace-registry", migrationThreeSql),
  migration(4, "durable-session-ledger", migrationFourSql),
  migration(5, "codex-session-activation", migrationFiveSql),
  migration(6, "durable-session-turns", migrationSixSql),
  migration(7, "durable-terminal-contract", migrationSevenSql),
  migration(8, "local-v1-orchestration", migrationEightSql),
  migration(9, "durable-live-terminal-authority", migrationNineSql),
  migration(10, "command-receipt-recent-indexes", migrationTenSql),
  migration(11, "integration-authorization-and-permits", migrationElevenSql),
  migration(12, "neutral-execution-selection", migrationTwelveSql),
  migration(13, "pi-rpc-authorization", migrationThirteenSql),
  migration(14, "pi-rpc-session-authority", migrationFourteenSql),
  migration(15, "execution-instance-folder-bind", migrationFifteenSql),
  migration(16, "execution-command-operation", migrationSixteenSql),
  migration(17, "execution-file-read-operation", migrationSeventeenSql),
  migration(18, "invocation-session-attachment", migrationEighteenSql),
  migration(19, "session-mailbox", migrationNineteenSql),
  migration(20, "initial-execution-placement", migrationTwentySql),
  migration(21, "local-worktree-ledger", migrationTwentyOneSql),
  migration(22, "local-safe-point-relocation", migrationTwentyTwoSql),
  migration(23, "provider-credential-lease-authority", migrationTwentyThreeSql),
  migration(24, "managed-pi-provider-selection", migrationTwentyFourSql),
  migration(25, "multi-project-workspace-context", migrationTwentyFiveSql),
  migration(26, "voice-pi-relay-lifecycle", migrationTwentySixSql),
  migration(
    27,
    "voice-pi-relay-runtime-session-identity",
    migrationTwentySevenSql,
  ),
  migration(28, "voice-pi-relay-preview-proof", migrationTwentyEightSql),
  migration(29, "fixed-pi-session-writes", migrationTwentyNineSql),
  migration(30, "managed-voice-turn-preview-binding", migrationThirtySql),
  migration(31, "immutable-session-agent-definitions", migrationThirtyOneSql),
  migration(32, "session-agent-permission-grants", migrationThirtyTwoSql),
  migration(33, "project-context-notes", migrationThirtyThreeSql),
  migration(34, "session-spawns", migrationThirtyFourSql),
  migration(35, "workspace-containers", migrationThirtyFiveSql),
  migration(36, "project-metadata-previews", migrationThirtySixSql),
  migration(37, "record-only-external-interactions", migrationThirtySevenSql),
  migration(38, "vendor-executor-connections", migrationThirtyEightSql),
  migration(39, "vendor-executor-session-bindings", migrationThirtyNineSql),
  migration(40, "vendor-integration-authorizations", migrationFortySql),
  migration(41, "session-stop-resume", migrationFortyOneSql),
  migration(42, "connection-usage", migrationFortyTwoSql),
  migration(43, "advisory-leases", migrationFortyThreeSql),
  migration(44, "emergency-holds", migrationFortyFourSql),
  migration(45, "gateway-connections", migrationFortyFiveSql),
  migration(46, "run-ledger", migrationFortySixSql),
  migration(47, "session-credentials-and-guards", migrationFortySevenSql),
  migration(48, "session-worktrees", migrationFortyEightSql),
  migration(49, "session-adoption", migrationFortyNineSql),
  migration(50, "session-stream-records", migrationFiftySql),
  migration(51, "remote-nodes", migrationFiftyOneSql),
  migration(52, "adoption-previews-only", migrationFiftyTwoSql),
  migration(53, "connection-setup-previews", migrationFiftyThreeSql),
  migration(54, "session-approvals", migrationFiftyFourSql),
  migration(55, "session-worker-skills", migrationFiftyFiveSql),
  migration(56, "runtime-failure-details", migrationFiftySixSql),
  migration(57, "permit-containment", migrationFiftySevenSql),
  migration(58, "session-titles", migrationFiftyEightSql),
  migration(59, "pi-rpc-interpreter-version", migrationFiftyNineSql),
  migration(60, "team-workspace-bootstrap", migrationSixtySql),
  migration(61, "harness-update-policy", migrationSixtyOneSql),
  migration(62, "session-effort", migrationSixtyTwoSql),
  migration(63, "agent-definitions", migrationSixtyThreeSql),
  migration(64, "scheduled-sessions", migrationSixtyFourSql),
  migration(65, "manual-routine-fires", migrationSixtyFiveSql),
  migration(66, "remote-node-register-previews", migrationSixtySixSql),
  migration(67, "terminal-output-in-memory", migrationSixtySevenSql),
  migration(68, "connection-access", migrationSixtyEightSql),
  {
    checksum: migrationChecksum(migrationSixtyNineSql),
    name: "event-journal",
    run: runEventJournalMigration,
    sql: migrationSixtyNineSql,
    version: 69,
  },
  migration(70, "session-start-directory", migrationSeventySql),
  migration(71, "event-journal-node-id", migrationSeventyOneSql),
  migration(72, "receipt-aggregate-revision", migrationSeventyTwoSql),
  migration(73, "event-row-state-columns", migrationSeventyThreeSql),
  migration(74, "event-journal-counters", migrationSeventyFourSql),
  migration(75, "connection-session-capacity", migrationSeventyFiveSql),
  migration(76, "approval-grants", migrationSeventySixSql),
  {
    checksum: migrationChecksum(migrationSeventySevenSql),
    name: "session-activity",
    run: runSessionActivityMigration,
    sql: migrationSeventySevenSql,
    version: 77,
  },
  migration(78, "host-authority-sessions", migrationSeventyEightSql),
  migration(79, "session-labels", migrationSeventyNineSql),
  migration(80, "session-archived-at", migrationEightySql),
  {
    checksum: migrationChecksum(migrationEightyOneSql),
    name: "session-status",
    run: runSessionActivityMigration,
    sql: migrationEightyOneSql,
    version: 81,
  },
  migration(82, "webhooks", migrationEightyTwoSql),
  migration(83, "turn-signal", migrationEightyThreeSql),
  migration(84, "routine-agent", migrationEightyFourSql),
  migration(85, "routine-continue", migrationEightyFiveSql),
  migration(86, "executor-binding-id", migrationEightySixSql),
  migration(87, "agent-work-board", migrationEightySevenSql),
  migration(88, "node-pairings", migrationEightyEightSql),
  migration(89, "github-pull-requests", migrationEightyNineSql),
  migration(90, "session-goals", migrationNinetySql),
  migration(91, "gateway-key-reference", migrationNinetyOneSql),
  migration(92, "turn-attachments", migrationNinetyTwoSql),
  migration(93, "routine-triggers", migrationNinetyThreeSql),
  migration(94, "routine-event", migrationNinetyFourSql),
  migration(95, "person-inbox", migrationNinetyFiveSql),
  migration(96, "project-instructions", migrationNinetySixSql),
  migration(97, "board-task-claims", migrationNinetySevenSql),
  migration(98, "board-task-needs", migrationNinetyEightSql),
  migration(99, "project-knowledge", migrationNinetyNineSql),
  migration(100, "routine-schedule-kinds", migrationOneHundredSql),
  migration(101, "session-delegation", migrationOneHundredOneSql),
  migration(102, "secret-requests", migrationOneHundredTwoSql),
  migration(103, "session-setup-approvals", migrationOneHundredThreeSql),
  migration(104, "bot-principals", migrationOneHundredFourSql),
  migration(105, "session-spawn-caps", migrationOneHundredFiveSql),
  migration(106, "bot-confirmations", migrationOneHundredSixSql),
  migration(107, "routine-precheck", migrationOneHundredSevenSql),
  migration(108, "session-goal-dod", migrationOneHundredEightSql),
  migration(109, "session-drift-states", migrationOneHundredNineSql),
  migration(110, "session-remote-children", migrationOneHundredTenSql),
  migration(111, "inbox-goal-drift", migrationOneHundredElevenSql),
  migration(112, "session-pause-marker", migrationOneHundredTwelveSql),
  migration(
    113,
    "integration-permit-owner-kind-bound",
    migrationOneHundredThirteenSql,
  ),
  migration(114, "drift-silent-turn-rule", migrationOneHundredFourteenSql),
  migration(115, "routine-definition-edit", migrationOneHundredFifteenSql),
  migration(
    116,
    "session-claim-writer-and-detachment",
    migrationOneHundredSixteenSql,
  ),
  migration(117, "integration-pi-executors", migrationOneHundredSeventeenSql),
  migration(118, "pr-links-through-the-host", migrationOneHundredEighteenSql),
  migration(119, "vendor-session-model", migrationOneHundredNineteenSql),
  migration(120, "integration-acp-executors", migrationOneHundredTwentySql),
  migration(121, "connection-endpoint-host", migrationOneHundredTwentyOneSql),
  migration(122, "session-parent-wakes", migrationOneHundredTwentyTwoSql),
  migration(
    123,
    "session-child-question-approval-wakes",
    migrationOneHundredTwentyThreeSql,
  ),
  migration(124, "project-pages", migrationOneHundredTwentyFourSql),
  migration(
    125,
    "session-remote-child-wakes",
    migrationOneHundredTwentyFiveSql,
  ),
  migration(126, "event-subscriptions", migrationOneHundredTwentySixSql),
  migration(127, "session-synced-skills", migrationOneHundredTwentySevenSql),
  migration(128, "session-pins", migrationOneHundredTwentyEightSql),
  migration(129, "session-turn-native-ids", migrationOneHundredTwentyNineSql),
  migration(130, "session-search-index", migrationOneHundredThirtySql),
  migration(131, "pr-unlink", migrationOneHundredThirtyOneSql),
  migration(132, "session-worktree-restore", migrationOneHundredThirtyTwoSql),
  migration(133, "session-goal-versions", migrationOneHundredThirtyThreeSql),
  migration(
    134,
    "project-guard-browser-network",
    migrationOneHundredThirtyFourSql,
  ),
  migration(135, "secret-use-intents", migrationOneHundredThirtyFiveSql),
  migration(136, "session-executor-settings", migrationOneHundredThirtySixSql),
  migration(
    137,
    "session-messages-across-workspaces",
    migrationOneHundredThirtySevenSql,
  ),
  migration(138, "inbox-must-read", migrationOneHundredThirtyEightSql),
  migration(139, "claude-code-login-owner", migrationOneHundredThirtyNineSql),
  migration(
    140,
    "mcp-servers-and-session-tool-selections",
    migrationOneHundredFortySql,
  ),
  migration(
    141,
    "session-usage-limit-recovery",
    migrationOneHundredFortyOneSql,
  ),
  migration(142, "project-links", migrationOneHundredFortyTwoSql),
];

export const LATEST_SCHEMA_VERSION = migrations.length;

export const schemaTagForVersion = (version: number): string =>
  `maia.node-storage/v${String(version)}`;

const migrationRowSchema = Schema.Struct({
  checksum: Schema.String,
  name: Schema.String,
  version: Schema.Number,
});
const decodeMigrationRow = Schema.decodeUnknownSync(migrationRowSchema);
const schemaTagRowSchema = Schema.Struct({ value: Schema.String });
const decodeSchemaTagRow = Schema.decodeUnknownSync(schemaTagRowSchema);
const numberRowSchema = Schema.Record(Schema.String, Schema.Number);
const decodeNumberRow = Schema.decodeUnknownSync(numberRowSchema);
const stringRowSchema = Schema.Record(Schema.String, Schema.String);
const decodeStringRow = Schema.decodeUnknownSync(stringRowSchema);

export const readPragmaNumber = (
  database: DatabaseSync,
  sql: string,
): number => {
  const value = Object.values(decodeNumberRow(database.prepare(sql).get()))[0];
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new TypeError("SQLite returned an invalid numeric pragma.");
  }
  return value;
};

export const readPragmaString = (
  database: DatabaseSync,
  sql: string,
): string => {
  const value = Object.values(decodeStringRow(database.prepare(sql).get()))[0];
  if (value === undefined) {
    throw new TypeError("SQLite returned an invalid string pragma.");
  }
  return value;
};

export const verifyIntegrity = (database: DatabaseSync): void => {
  if (
    readPragmaString(database, "PRAGMA quick_check(1)") !== "ok" ||
    database.prepare("PRAGMA foreign_key_check").get() !== undefined
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database failed its integrity check.",
    );
  }
};

const configureSecurityPragmas = (database: DatabaseSync): void => {
  database.enableLoadExtension(false);
  const optionalDatabase = database as unknown as {
    readonly enableDefensive?: (active: boolean) => void;
  };
  optionalDatabase.enableDefensive?.(true);
  database.exec(`
    PRAGMA busy_timeout = ${String(sqlitePolicy.busyTimeoutMs)};
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA journal_size_limit = ${String(sqlitePolicy.maximumWalBytes)};
    PRAGMA synchronous = FULL;
    PRAGMA temp_store = MEMORY;
    PRAGMA trusted_schema = OFF;
    PRAGMA wal_autocheckpoint = 1000;
  `);
};

const requireCompatibleApplicationId = (database: DatabaseSync): number => {
  const applicationId = readPragmaNumber(database, "PRAGMA application_id");
  if (applicationId !== 0 && applicationId !== sqlitePolicy.applicationId) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The database file belongs to a different application.",
    );
  }
  return applicationId;
};

const initializeApplicationId = (
  database: DatabaseSync,
  applicationId: number,
): void => {
  if (applicationId === sqlitePolicy.applicationId) return;
  database.exec(
    `PRAGMA application_id = ${String(sqlitePolicy.applicationId)}`,
  );
};

const verifyInitializedApplicationId = (database: DatabaseSync): void => {
  if (
    readPragmaNumber(database, "PRAGMA application_id") !==
    sqlitePolicy.applicationId
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database application identifier was not persisted.",
    );
  }
};

const enforcePageLimit = (database: DatabaseSync): void => {
  const pageSize = readPragmaNumber(database, "PRAGMA page_size");
  if (pageSize < 512 || pageSize > sqlitePolicy.maximumPageBytes) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database uses an unsupported page size.",
    );
  }
  const maximumPages = Math.floor(sqlitePolicy.maximumDatabaseBytes / pageSize);
  database.exec(`PRAGMA max_page_count = ${String(maximumPages)}`);
};

export const configureDatabase = (database: DatabaseSync): void => {
  configureSecurityPragmas(database);
  requireCompatibleApplicationId(database);
  enforcePageLimit(database);
};

export type MigrationRow = typeof migrationRowSchema.Type;

const migrationMatches = (
  row: MigrationRow,
  expected: Migration | undefined,
): boolean =>
  row.version === expected?.version &&
  row.name === expected?.name &&
  row.checksum === expected?.checksum;

export const readMigrationRows = (
  database: DatabaseSync,
): readonly MigrationRow[] =>
  database
    .prepare(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    )
    .all()
    .map((row) => decodeMigrationRow(row));

/**
 * Whether `rows` match the migrations this executable applies up to
 * `version`: the same versions, names and checksums, with none missing or extra.
 */
export const migrationHistoryMatches = (
  rows: readonly MigrationRow[],
  version: number,
): boolean => {
  const expected = migrations.filter(
    (migration) => migration.version <= version,
  );
  return (
    rows.length === expected.length &&
    rows.every((row, index) => migrationMatches(row, expected[index]))
  );
};

const verifyAppliedMigrations = (
  database: DatabaseSync,
  targetVersion: number,
): void => {
  if (!migrationHistoryMatches(readMigrationRows(database), targetVersion)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database migration history does not match this executable.",
    );
  }
};

type MigrationWrite = {
  readonly afterMigration?: (version: number) => void;
  readonly appliedAt: string;
  readonly database: DatabaseSync;
  readonly freshFourteenEligible: boolean;
  readonly insert: ReturnType<DatabaseSync["prepare"]>;
  readonly writeSchemaTag: ReturnType<DatabaseSync["prepare"]>;
};

const migrationFourteenSourceTablesAreEmpty = (
  database: DatabaseSync,
): boolean =>
  [
    'SELECT 1 FROM "sessions" LIMIT 1',
    'SELECT 1 FROM "session_runtime_activations" LIMIT 1',
    'SELECT 1 FROM "session_turns" LIMIT 1',
    'SELECT 1 FROM "pi_rpc_authorization_permits" LIMIT 1',
  ].every((sql) => database.prepare(sql).get() === undefined);

const migrationSqlForWrite = (
  write: MigrationWrite,
  migration: Migration,
): string =>
  migration.version === 14 &&
  write.freshFourteenEligible &&
  write.database.isTransaction &&
  migrationFourteenSourceTablesAreEmpty(write.database)
    ? migrationFourteenFreshSql
    : migration.sql;

const applyOneMigration = (
  write: MigrationWrite,
  migration: Migration,
): void => {
  const sql = migrationSqlForWrite(write, migration);
  if (migration.run === undefined) write.database.exec(sql);
  else migration.run(write.database, sql, write.appliedAt);
  write.insert.run(
    migration.version,
    migration.name,
    migration.checksum,
    write.appliedAt,
  );
  write.writeSchemaTag.run(schemaTagForVersion(migration.version));
  write.database.exec(`PRAGMA user_version = ${String(migration.version)}`);
  write.afterMigration?.(migration.version);
};

const ensureMigrationInfrastructure = (database: DatabaseSync): void => {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL,
    name TEXT UNIQUE NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS storage_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`);
};

export const readSchemaTag = (database: DatabaseSync): string | undefined => {
  const row = database
    .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
    .get();
  return row === undefined ? undefined : decodeSchemaTagRow(row).value;
};

const verifySchemaTag = (
  database: DatabaseSync,
  schemaVersion: number,
): void => {
  const actual = readSchemaTag(database);
  const expected =
    schemaVersion === 0 ? undefined : schemaTagForVersion(schemaVersion);
  if (actual !== expected) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia database schema tag does not match its numeric version.",
    );
  }
};

const requireSupportedVersion = (
  database: DatabaseSync,
  targetVersion: number,
): number => {
  const current = readPragmaNumber(database, "PRAGMA user_version");
  if (current > targetVersion) {
    throw makeStorageIncompatibleError({
      databaseSchemaVersion: current,
      reason: "newer",
      supportedSchemaVersion: targetVersion,
    });
  }
  return current;
};

const makeMigrationWrite = (
  input: MigrationBatchInput,
  freshFourteenEligible: boolean,
): MigrationWrite => ({
  ...(input.afterMigration === undefined
    ? {}
    : { afterMigration: input.afterMigration }),
  appliedAt: input.appliedAt,
  database: input.database,
  freshFourteenEligible,
  insert: input.database.prepare(
    "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
  ),
  writeSchemaTag: input.database.prepare(
    "INSERT INTO storage_metadata(key, value) VALUES ('schema_tag', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ),
});

const applyPendingMigrations = (
  write: MigrationWrite,
  currentVersion: number,
  targetVersion: number,
): void => {
  migrations
    .filter(
      ({ version }) => version > currentVersion && version <= targetVersion,
    )
    .forEach((migration) => {
      applyOneMigration(write, migration);
    });
};

const applyPendingMigrationState = (
  input: MigrationBatchInput,
  currentVersion: number,
  freshFourteenEligible: boolean,
): void => {
  ensureMigrationInfrastructure(input.database);
  verifyAppliedMigrations(input.database, currentVersion);
  verifySchemaTag(input.database, currentVersion);
  applyPendingMigrations(
    makeMigrationWrite(input, freshFourteenEligible),
    currentVersion,
    input.targetVersion,
  );
};

type MigrationBatchInput = {
  readonly afterMigration?: (version: number) => void;
  readonly appliedAt: string;
  readonly database: DatabaseSync;
  readonly targetVersion: number;
};

const isFreshV14Eligible = (input: {
  readonly applicationId: number;
  readonly currentVersion: number;
  readonly database: DatabaseSync;
}): boolean =>
  input.currentVersion === 0 &&
  input.applicationId === 0 &&
  !input.database.isTransaction &&
  input.database
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1",
    )
    .get() === undefined;

/** Whether a scrubbing migration's rewrite or backup scrub has yet to finish. */
export const isScrubPending = (database: DatabaseSync): boolean =>
  database
    .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'storage_scrub_pending'")
    .get() !== undefined;

/**
 * Rewrites the database while a migration's retry marker exists. The Node main open calls it; other callers apply migrations and never rewrite or contend, so no freed
 * page keeps the content it dropped once the next checkpoint moves the
 * rewritten pages into the main file. `VACUUM` cannot run inside the
 * migration transaction, so a crash or failure after the commit leaves the
 * marker, and the next start repeats the rewrite. A database created fresh
 * rewrites once, so every route reaches the same schema.
 */
export const rewriteIfScrubPending = (database: DatabaseSync): void => {
  if (isScrubPending(database)) database.exec("VACUUM");
};

/** Ends the retry marker once the rewrite and the backup scrub both finished. */
export const finishScrub = (database: DatabaseSync): void => {
  database.exec("DROP TABLE IF EXISTS storage_scrub_pending");
};

const verifyCurrentSchema = (
  database: DatabaseSync,
  targetVersion: number,
): void => {
  verifyAppliedMigrations(database, targetVersion);
  verifySchemaTag(database, targetVersion);
};

const applyMigrationBatch = (input: MigrationBatchInput): void => {
  const { database, targetVersion } = input;
  const currentVersion = requireSupportedVersion(database, targetVersion);
  const applicationId = requireCompatibleApplicationId(database);
  const eligibility = { applicationId, currentVersion, database };
  const freshFourteenEligible = isFreshV14Eligible(eligibility);
  if (
    currentVersion === targetVersion &&
    applicationId === sqlitePolicy.applicationId
  ) {
    verifyCurrentSchema(database, targetVersion);
    return;
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    initializeApplicationId(database, applicationId);
    if (currentVersion !== targetVersion) {
      applyPendingMigrationState(input, currentVersion, freshFourteenEligible);
    }
    verifyAppliedMigrations(database, targetVersion);
    verifySchemaTag(database, targetVersion);
    verifyInitializedApplicationId(database);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const applyMigrations = (
  database: DatabaseSync,
  targetVersion: number,
  appliedAt: string,
): void => {
  applyMigrationBatch({ appliedAt, database, targetVersion });
};

export const migrationInternals = {
  applyMigrationBatch,
  migrations,
} as const;
