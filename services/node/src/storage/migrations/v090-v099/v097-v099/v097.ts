import { MAX_BOARD_OUTCOME_BYTES } from "@maiaos/protocol";

/**
 * Board tasks with claim and lease (BRD-1b). `board_tasks` gives a board
 * thread the state the Node keeps, the revision every change compares and the
 * claim that holds it: the claimant, its Session when a Session claimed (its
 * own column, so a Session's held tasks read by index; a Session may hold any
 * number), the digest of the claim token and the lease. The Node derives an
 * expired lease or an ended claim as ready when it reads, so no timer writes
 * here. `claimant_session_ended` turns 1 when the claimant Session stops,
 * fails or its row goes, in the same transaction, whatever path ends it; a
 * resume never turns it back, so the claim stays ended. A migration that
 * rebuilds `sessions` recreates the two Session triggers. A Run ledger thread
 * stays the ledger's: it has no row here, and a trigger refuses one.
 */
export const migrationNinetySevenSql = `
CREATE TABLE board_tasks (
  thread_id TEXT PRIMARY KEY REFERENCES board_threads(thread_id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN (
    'waiting', 'ready', 'claimed', 'blocked', 'completed', 'failed', 'cancelled')),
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
  CHECK ((state = 'claimed') = (claimant IS NOT NULL)),
  CHECK ((claimant IS NULL) = (claim_token_digest IS NULL)),
  CHECK ((claimant IS NULL) = (claimed_at IS NULL)),
  CHECK ((claimant IS NULL) = (lease_expires_at IS NULL)),
  CHECK (claimant_session_id IS NULL OR claimant IS NOT NULL),
  CHECK ((claimant_session_id IS NULL) = (claimant_session_ended IS NULL)),
  CHECK (outcome IS NULL OR state IN ('completed', 'failed'))
) STRICT, WITHOUT ROWID;
CREATE INDEX board_tasks_claimant_session ON board_tasks(claimant_session_id)
  WHERE claimant_session_id IS NOT NULL;

CREATE TRIGGER board_tasks_not_ledger BEFORE INSERT ON board_tasks
WHEN (SELECT ledger_task_id FROM board_threads WHERE thread_id = NEW.thread_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a Run ledger thread changes only through the Run ledger');
END;

CREATE TRIGGER board_tasks_session_ended AFTER UPDATE OF state ON sessions
WHEN NEW.state IN ('stopped', 'failed')
BEGIN
  UPDATE board_tasks SET claimant_session_ended = 1
  WHERE claimant_session_id = NEW.session_id AND claimant_session_ended = 0;
END;

CREATE TRIGGER board_tasks_session_deleted AFTER DELETE ON sessions
BEGIN
  UPDATE board_tasks SET claimant_session_ended = 1
  WHERE claimant_session_id = OLD.session_id AND claimant_session_ended = 0;
END;
`;
