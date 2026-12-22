/**
 * Scheduled Sessions. A routine stores one cron schedule and the template of
 * the Session each fire creates; its definition never changes, and a disabled
 * routine stays disabled. `routine_fires` keeps every slot's outcome as evidence.
 */
export const migrationSixtyFourSql = `
CREATE TABLE routines (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  routine_id TEXT UNIQUE NOT NULL CHECK (
    length(routine_id) = 40 AND substr(routine_id, 1, 8) = 'routine_'
    AND substr(routine_id, 9) NOT GLOB '*[^a-f0-9]*'
  ),
  name TEXT NOT NULL CHECK (length(name) >= 1),
  cron_expression TEXT NOT NULL CHECK (length(cron_expression) BETWEEN 9 AND 324),
  time_zone TEXT NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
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
  CHECK (connection_id IS NOT NULL OR executor IS NOT NULL),
  CHECK (model IS NULL OR connection_id IS NOT NULL)
) STRICT;
CREATE INDEX routines_due ON routines(next_fire_at) WHERE state = 'active';
CREATE INDEX routines_project_state ON routines(project_id, state);

CREATE TRIGGER routines_definition_immutable
BEFORE UPDATE OF routine_id, name, cron_expression, time_zone, project_id,
  connection_id, executor, model, prompt, confirmed_by, created_at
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
  scheduled_at TEXT NOT NULL,
  missed INTEGER CHECK (missed IS NULL OR missed >= 1),
  outcome TEXT NOT NULL CHECK (
    outcome IN ('failed', 'launching', 'skipped', 'started')
  ),
  reason TEXT CHECK (reason IS NULL OR reason IN (
    'connection_disabled', 'held', 'launch_failed', 'outcome_unknown',
    'overlap', 'saturated', 'workspace_unavailable'
  )),
  session_id TEXT,
  turn_id TEXT,
  recorded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (routine_id, scheduled_at),
  CHECK ((outcome IN ('failed', 'skipped')) = (reason IS NOT NULL)),
  CHECK (outcome <> 'skipped' OR (reason = 'overlap' AND session_id IS NULL)),
  CHECK (outcome <> 'started' OR (session_id IS NOT NULL AND turn_id IS NOT NULL)),
  CHECK (turn_id IS NULL OR session_id IS NOT NULL)
) STRICT;
CREATE INDEX routine_fires_recent ON routine_fires(routine_id, sequence);
CREATE INDEX routine_fires_session ON routine_fires(session_id)
  WHERE session_id IS NOT NULL;

CREATE TRIGGER routine_fires_identity_immutable
BEFORE UPDATE OF fire_id, routine_id, scheduled_at, missed, recorded_at
ON routine_fires
BEGIN SELECT RAISE(ABORT, 'A routine fire identity is immutable'); END;
CREATE TRIGGER routine_fires_settled_final BEFORE UPDATE ON routine_fires
WHEN OLD.outcome <> 'launching'
BEGIN SELECT RAISE(ABORT, 'A settled routine fire is final'); END;
CREATE TRIGGER routine_fires_retained BEFORE DELETE ON routine_fires
BEGIN SELECT RAISE(ABORT, 'Routine fires are evidence, never deleted'); END;

CREATE TABLE routine_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX routine_previews_expiry ON routine_previews(expires_at);
`;
