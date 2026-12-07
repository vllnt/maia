import {
  MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX,
  MAX_ORCHESTRATION_MAILBOX_CONTENT_BYTES,
  MAX_ORCHESTRATION_MESSAGE_BODY_BYTES,
  MAX_ORCHESTRATION_MESSAGE_SUBJECT_BYTES,
  MAX_ORCHESTRATION_TASK_OBJECTIVE_BYTES,
} from "@maiaos/protocol";

export const migrationEightSql = `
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
