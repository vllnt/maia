/**
 * A Routine runs a Project Agent. A routine names an Agent alone, or an
 * executor or a Connection for the Session as before, never both; the fire
 * reads the Agent's current revision, so a template carries no model. A fire
 * can fail with `agent_disabled`. SQLite cannot relax a table constraint, so
 * this migration rebuilds `routines`; `routine_fires` references it, so it
 * goes first and returns with its rows, sequence, indexes and triggers.
 */
export const migrationEightyFourSql = `
CREATE TABLE routine_fires_held AS SELECT * FROM routine_fires;
DROP TABLE routine_fires;

CREATE TABLE routines_v84 (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  routine_id TEXT UNIQUE NOT NULL CHECK (
    length(routine_id) = 40 AND substr(routine_id, 1, 8) = 'routine_'
    AND substr(routine_id, 9) NOT GLOB '*[^a-f0-9]*'
  ),
  name TEXT NOT NULL CHECK (length(name) >= 1),
  cron_expression TEXT NOT NULL CHECK (length(cron_expression) BETWEEN 9 AND 324),
  time_zone TEXT NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  agent_id TEXT REFERENCES agents(agent_id) ON DELETE RESTRICT,
  connection_id TEXT REFERENCES connections(connection_id) ON DELETE RESTRICT,
  executor TEXT CHECK (executor IS NULL OR length(executor) BETWEEN 1 AND 64),
  model TEXT CHECK (model IS NULL OR length(model) >= 1),
  prompt TEXT NOT NULL CHECK (length(prompt) >= 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled', 'paused')),
  next_fire_at TEXT,
  confirmed_by TEXT NOT NULL CHECK (length(confirmed_by) >= 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((state = 'active') = (next_fire_at IS NOT NULL)),
  CHECK ((agent_id IS NULL) = (connection_id IS NOT NULL OR executor IS NOT NULL)),
  CHECK (model IS NULL OR connection_id IS NOT NULL)
) STRICT;

INSERT INTO routines_v84(sequence, routine_id, name, cron_expression,
  time_zone, project_id, connection_id, executor, model, prompt, state,
  next_fire_at, confirmed_by, revision, created_at, updated_at)
SELECT sequence, routine_id, name, cron_expression, time_zone, project_id,
  connection_id, executor, model, prompt, state, next_fire_at, confirmed_by,
  revision, created_at, updated_at FROM routines;

DROP TABLE routines;
ALTER TABLE routines_v84 RENAME TO routines;

CREATE INDEX routines_due ON routines(next_fire_at) WHERE state = 'active';
CREATE INDEX routines_project_state ON routines(project_id, state);

CREATE TRIGGER routines_definition_immutable
BEFORE UPDATE OF routine_id, name, cron_expression, time_zone, project_id,
  agent_id, connection_id, executor, model, prompt, confirmed_by, created_at
ON routines
BEGIN SELECT RAISE(ABORT, 'A routine definition is immutable'); END;
CREATE TRIGGER routines_disable_final BEFORE UPDATE OF state ON routines
WHEN OLD.state = 'disabled' AND NEW.state <> 'disabled'
BEGIN SELECT RAISE(ABORT, 'A disabled routine stays disabled'); END;
CREATE TRIGGER routines_retained BEFORE DELETE ON routines
BEGIN SELECT RAISE(ABORT, 'Routines are disabled, never deleted'); END;

CREATE TABLE routine_fires (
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
    'agent_disabled', 'connection_disabled', 'held', 'launch_failed',
    'outcome_unknown', 'overlap', 'routine_not_active', 'saturated',
    'workspace_unavailable'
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

INSERT INTO routine_fires(sequence, fire_id, routine_id, trigger_kind,
  scheduled_at, missed, outcome, reason, session_id, turn_id, recorded_at,
  claimed_at, updated_at)
SELECT sequence, fire_id, routine_id, trigger_kind, scheduled_at, missed,
  outcome, reason, session_id, turn_id, recorded_at, claimed_at, updated_at
FROM routine_fires_held ORDER BY sequence;
DROP TABLE routine_fires_held;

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
