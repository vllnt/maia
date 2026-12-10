import {
  MAX_BOARD_OUTCOME_BYTES,
  MAX_BOARD_TASK_NEEDS,
} from "@maiaos/protocol";

/**
 * The Task model (TASK-MODEL-1). Board tasks gain two stored states,
 * `triage` (intake a person accepts before any claim) and `in_review`
 * (keeps its claim), a priority (`normal` for every task stored before it,
 * so the claim order of existing tasks does not change), a person assignee
 * beside the Agent one, and a claim with no lease: it holds until its
 * Session ends. SQLite cannot widen a CHECK in place, so the migration
 * rebuilds `board_tasks` and its child `board_task_needs` with every row,
 * the child first so no row ever points at a dropped table, then makes
 * their triggers and indexes again.
 *
 * `board_task_activity` is a task's history, which no row update or delete
 * changes: who changed it (an `external` account appears, never acts), from
 * where (`maia`, `node` or `sync`) and the revision. The Session triggers
 * now also record `session.ended` for a claim with no lease and for any
 * claim in review, at the Session's own last change time; that task then
 * reads `blocked` for a person.
 */
export const migrationOneHundredFiftyFiveSql = `
DROP TRIGGER board_tasks_session_ended;
DROP TRIGGER board_tasks_session_deleted;

CREATE TABLE board_tasks_v155 (
  thread_id TEXT PRIMARY KEY REFERENCES board_threads(thread_id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('triage', 'waiting', 'ready', 'claimed',
    'in_review', 'blocked', 'completed', 'failed', 'cancelled')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  claimant TEXT CHECK (claimant IS NULL OR (
    json_valid(claimant) AND json_type(claimant) = 'object'
    AND length(CAST(claimant AS BLOB)) <= 1024)),
  claimant_session_id TEXT CHECK (
    claimant_session_id IS NULL OR length(claimant_session_id) BETWEEN 1 AND 128),
  claimant_session_ended INTEGER CHECK (
    claimant_session_ended IS NULL OR claimant_session_ended IN (0, 1)),
  claim_token_digest TEXT CHECK (claim_token_digest IS NULL OR (
    length(claim_token_digest) = 64 AND claim_token_digest NOT GLOB '*[^0-9a-f]*')),
  claimed_at TEXT,
  lease_expires_at TEXT,
  outcome TEXT CHECK (outcome IS NULL OR
    length(CAST(outcome AS BLOB)) BETWEEN 1 AND ${String(MAX_BOARD_OUTCOME_BYTES)}),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  assignee TEXT CHECK (assignee IS NULL OR (
    length(assignee) BETWEEN 1 AND 64
    AND assignee GLOB '[a-z0-9]*' AND assignee NOT GLOB '*[^a-z0-9._-]*')),
  person_assignee TEXT CHECK (
    person_assignee IS NULL OR length(person_assignee) BETWEEN 1 AND 128),
  priority TEXT NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
  CHECK ((state IN ('claimed', 'in_review')) = (claimant IS NOT NULL)),
  CHECK ((claimant IS NULL) = (claim_token_digest IS NULL)),
  CHECK ((claimant IS NULL) = (claimed_at IS NULL)),
  CHECK (lease_expires_at IS NULL OR claimant IS NOT NULL),
  CHECK (claimant IS NULL OR lease_expires_at IS NOT NULL
    OR claimant_session_id IS NOT NULL),
  CHECK (claimant_session_id IS NULL OR claimant IS NOT NULL),
  CHECK ((claimant_session_id IS NULL) = (claimant_session_ended IS NULL)),
  CHECK (outcome IS NULL OR state IN ('completed', 'failed')),
  CHECK (assignee IS NULL OR person_assignee IS NULL)
) STRICT, WITHOUT ROWID;
INSERT INTO board_tasks_v155(thread_id, state, revision, claimant,
  claimant_session_id, claimant_session_ended, claim_token_digest, claimed_at,
  lease_expires_at, outcome, created_at, updated_at, assignee)
SELECT thread_id, state, revision, claimant, claimant_session_id,
  claimant_session_ended, claim_token_digest, claimed_at, lease_expires_at,
  outcome, created_at, updated_at, assignee FROM board_tasks;

CREATE TABLE board_task_needs_v155 (
  task_id TEXT NOT NULL REFERENCES board_tasks_v155(thread_id) ON DELETE RESTRICT,
  needed_task_id TEXT NOT NULL REFERENCES board_tasks_v155(thread_id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND ${String(MAX_BOARD_TASK_NEEDS - 1)}),
  PRIMARY KEY (task_id, needed_task_id),
  UNIQUE (task_id, position),
  CHECK (task_id <> needed_task_id)
) STRICT, WITHOUT ROWID;
INSERT INTO board_task_needs_v155(task_id, needed_task_id, position)
SELECT task_id, needed_task_id, position FROM board_task_needs;

DROP TABLE board_task_needs;
DROP TABLE board_tasks;
ALTER TABLE board_tasks_v155 RENAME TO board_tasks;
ALTER TABLE board_task_needs_v155 RENAME TO board_task_needs;

CREATE INDEX board_tasks_claimant_session ON board_tasks(claimant_session_id)
  WHERE claimant_session_id IS NOT NULL;
CREATE INDEX board_task_needs_needed ON board_task_needs(needed_task_id);

CREATE TRIGGER board_tasks_not_ledger BEFORE INSERT ON board_tasks
WHEN (SELECT ledger_task_id FROM board_threads WHERE thread_id = NEW.thread_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a Run ledger thread changes only through the Run ledger');
END;
CREATE TRIGGER board_task_needs_one_board BEFORE INSERT ON board_task_needs
WHEN (SELECT board_id FROM board_threads WHERE thread_id = NEW.task_id)
  IS NOT (SELECT board_id FROM board_threads WHERE thread_id = NEW.needed_task_id)
BEGIN
  SELECT RAISE(ABORT, 'a board task needs only tasks of its own board');
END;
CREATE TRIGGER board_task_needs_one_board_update BEFORE UPDATE ON board_task_needs
WHEN (SELECT board_id FROM board_threads WHERE thread_id = NEW.task_id)
  IS NOT (SELECT board_id FROM board_threads WHERE thread_id = NEW.needed_task_id)
BEGIN
  SELECT RAISE(ABORT, 'a board task needs only tasks of its own board');
END;

CREATE TABLE board_task_activity (
  sequence INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES board_tasks(thread_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  actor TEXT NOT NULL CHECK (json_valid(actor) AND json_type(actor) = 'object'
    AND json_extract(actor, '$.kind') IN ('person', 'bot', 'session', 'external')
    AND length(CAST(actor AS BLOB)) <= 1024),
  origin TEXT NOT NULL CHECK (origin IN ('maia', 'node', 'sync')),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  fields TEXT CHECK (fields IS NULL OR (
    json_valid(fields) AND json_type(fields) = 'array')),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 256),
  at TEXT NOT NULL
) STRICT;
CREATE INDEX board_task_activity_by_task ON board_task_activity(task_id, sequence);
CREATE TRIGGER board_task_activity_no_update BEFORE UPDATE ON board_task_activity
BEGIN
  SELECT RAISE(ABORT, 'board task activity is append-only');
END;
CREATE TRIGGER board_task_activity_no_delete BEFORE DELETE ON board_task_activity
BEGIN
  SELECT RAISE(ABORT, 'board task activity is append-only');
END;

CREATE TRIGGER board_tasks_session_ended AFTER UPDATE OF state ON sessions
WHEN NEW.state IN ('stopped', 'failed')
BEGIN
  INSERT INTO board_task_activity(task_id, revision, actor, origin, kind, command_id, at)
  SELECT thread_id, revision, claimant, 'node', 'session.ended',
    'session-ended:' || NEW.session_id, NEW.updated_at
  FROM board_tasks WHERE claimant_session_id = NEW.session_id
    AND claimant_session_ended = 0
    AND (lease_expires_at IS NULL OR state = 'in_review');
  UPDATE board_tasks SET claimant_session_ended = 1
  WHERE claimant_session_id = NEW.session_id AND claimant_session_ended = 0;
END;
CREATE TRIGGER board_tasks_session_deleted AFTER DELETE ON sessions
BEGIN
  INSERT INTO board_task_activity(task_id, revision, actor, origin, kind, command_id, at)
  SELECT thread_id, revision, claimant, 'node', 'session.ended',
    'session-ended:' || OLD.session_id, OLD.updated_at
  FROM board_tasks WHERE claimant_session_id = OLD.session_id
    AND claimant_session_ended = 0
    AND (lease_expires_at IS NULL OR state = 'in_review');
  UPDATE board_tasks SET claimant_session_ended = 1
  WHERE claimant_session_id = OLD.session_id AND claimant_session_ended = 0;
END;
`;
