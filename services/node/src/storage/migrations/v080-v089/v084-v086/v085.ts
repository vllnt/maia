/**
 * A standing Agent: a routine's `mode` is `new` (every earlier routine), a
 * Session per fire, or `continue`, a turn in the Agent's home Session. The mode
 * joins the immutable definition, and `routine_fires` is rebuilt, as in
 * migration 65, to accept the reason `home_session_unavailable`.
 */
export const migrationEightyFiveSql = `
ALTER TABLE routines ADD COLUMN mode TEXT NOT NULL DEFAULT 'new'
  CHECK (mode IN ('new', 'continue') AND (mode = 'new' OR agent_id IS NOT NULL));

DROP TRIGGER routines_definition_immutable;
CREATE TRIGGER routines_definition_immutable
BEFORE UPDATE OF routine_id, name, cron_expression, time_zone, project_id,
  agent_id, connection_id, executor, mode, model, prompt, confirmed_by,
  created_at
ON routines
BEGIN SELECT RAISE(ABORT, 'A routine definition is immutable'); END;

CREATE TABLE routine_fires_v85 (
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
    'agent_disabled', 'connection_disabled', 'held',
    'home_session_unavailable', 'launch_failed', 'outcome_unknown', 'overlap',
    'routine_not_active', 'saturated', 'workspace_unavailable'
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

INSERT INTO routine_fires_v85(sequence, fire_id, routine_id, trigger_kind,
  scheduled_at, missed, outcome, reason, session_id, turn_id, recorded_at,
  claimed_at, updated_at)
SELECT sequence, fire_id, routine_id, trigger_kind, scheduled_at, missed,
  outcome, reason, session_id, turn_id, recorded_at, claimed_at, updated_at
FROM routine_fires ORDER BY sequence;

DROP TABLE routine_fires;
ALTER TABLE routine_fires_v85 RENAME TO routine_fires;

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
