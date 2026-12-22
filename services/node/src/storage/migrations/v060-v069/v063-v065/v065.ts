/**
 * Manual Routine fires. A fire is a cron slot or a manual run. Cron fires keep
 * one row per slot and manual fires do not, so a run recorded at a slot's
 * instant never blocks that slot. A manual fire waits, `claimed_at` NULL,
 * until the scheduler's next tick claims and launches it; the tick that
 * records a cron fire claims it at once. SQLite cannot drop a table
 * constraint, so this migration rebuilds the table with its rows, sequence,
 * indexes and triggers.
 */
export const migrationSixtyFiveSql = `
CREATE TABLE routine_fires_v65 (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  fire_id TEXT UNIQUE NOT NULL CHECK (
    length(fire_id) = 37 AND substr(fire_id, 1, 5) = 'fire_'
    AND substr(fire_id, 6) NOT GLOB '*[^a-f0-9]*'
  ),
  routine_id TEXT NOT NULL REFERENCES routines(routine_id) ON DELETE RESTRICT,
  trigger_kind TEXT NOT NULL DEFAULT 'cron'
    CHECK (trigger_kind IN ('cron', 'manual')),
  scheduled_at TEXT NOT NULL,
  missed INTEGER CHECK (missed IS NULL OR missed >= 1),
  outcome TEXT NOT NULL CHECK (
    outcome IN ('failed', 'launching', 'skipped', 'started')
  ),
  reason TEXT CHECK (reason IS NULL OR reason IN (
    'connection_disabled', 'held', 'launch_failed', 'outcome_unknown',
    'overlap', 'routine_not_active', 'saturated', 'workspace_unavailable'
  )),
  session_id TEXT,
  turn_id TEXT,
  recorded_at TEXT NOT NULL,
  claimed_at TEXT,
  updated_at TEXT NOT NULL,
  CHECK ((outcome IN ('failed', 'skipped')) = (reason IS NOT NULL)),
  CHECK (outcome <> 'skipped' OR (reason = 'overlap' AND session_id IS NULL)),
  CHECK (outcome <> 'started' OR (session_id IS NOT NULL AND turn_id IS NOT NULL)),
  CHECK (turn_id IS NULL OR session_id IS NOT NULL),
  CHECK (trigger_kind = 'cron' OR missed IS NULL),
  CHECK (claimed_at IS NULL OR trigger_kind = 'manual'),
  CHECK (trigger_kind = 'cron' OR claimed_at IS NOT NULL OR (
    outcome = 'launching' AND session_id IS NULL
  ))
) STRICT;

INSERT INTO routine_fires_v65(sequence, fire_id, routine_id, scheduled_at,
  missed, outcome, reason, session_id, turn_id, recorded_at, updated_at)
SELECT sequence, fire_id, routine_id, scheduled_at, missed, outcome, reason,
  session_id, turn_id, recorded_at, updated_at FROM routine_fires;

DROP TABLE routine_fires;
ALTER TABLE routine_fires_v65 RENAME TO routine_fires;

CREATE UNIQUE INDEX routine_fires_slot ON routine_fires(routine_id, scheduled_at)
  WHERE trigger_kind = 'cron';
CREATE INDEX routine_fires_recent ON routine_fires(routine_id, sequence);
CREATE INDEX routine_fires_session ON routine_fires(session_id)
  WHERE session_id IS NOT NULL;
CREATE INDEX routine_fires_unclaimed ON routine_fires(sequence)
  WHERE trigger_kind = 'manual' AND claimed_at IS NULL;

CREATE TRIGGER routine_fires_identity_immutable
BEFORE UPDATE OF fire_id, routine_id, trigger_kind, scheduled_at, missed,
  recorded_at
ON routine_fires
BEGIN SELECT RAISE(ABORT, 'A routine fire identity is immutable'); END;
CREATE TRIGGER routine_fires_claimed_once BEFORE UPDATE OF claimed_at
ON routine_fires
WHEN OLD.claimed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'A routine fire is claimed once'); END;
CREATE TRIGGER routine_fires_settled_final BEFORE UPDATE ON routine_fires
WHEN OLD.outcome <> 'launching'
BEGIN SELECT RAISE(ABORT, 'A settled routine fire is final'); END;
CREATE TRIGGER routine_fires_retained BEFORE DELETE ON routine_fires
BEGIN SELECT RAISE(ABORT, 'Routine fires are evidence, never deleted'); END;
`;
