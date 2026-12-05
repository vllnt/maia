/**
 * A routine may send its prompt to one chosen Session (ROUTINE-SESSION): a
 * `continue` routine names its target in `session_id`, with an Agent or
 * without one, where before a `continue` routine always sent to its Agent's
 * home Session. A routine that targets a Session takes its route from that
 * Session, so it names no Connection or executor. The target may change by
 * an update, so `session_id` stays out of the immutable definition. SQLite
 * cannot relax a table constraint, so this migration rebuilds `routines`, and
 * everything that references it returns with its rows, sequence, indexes and
 * triggers, as in migrations 100 and 107.
 */
export const migrationOneHundredThirtyEightSql = `
CREATE TABLE routine_trigger_calls_held AS SELECT * FROM routine_trigger_calls;
CREATE TABLE routine_triggers_held AS SELECT * FROM routine_triggers;
CREATE TABLE routine_fires_held AS SELECT * FROM routine_fires;
DROP TABLE routine_trigger_calls;
DROP TABLE routine_triggers;
DROP TABLE routine_fires;

CREATE TABLE routines_v138 (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  routine_id TEXT UNIQUE NOT NULL CHECK (
    length(routine_id) = 40 AND substr(routine_id, 1, 8) = 'routine_'
    AND substr(routine_id, 9) NOT GLOB '*[^a-f0-9]*'
  ),
  name TEXT NOT NULL CHECK (length(name) >= 1),
  cron_expression TEXT CHECK (
    cron_expression IS NULL OR length(cron_expression) BETWEEN 9 AND 324
  ),
  time_zone TEXT CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64),
  event_kind TEXT CHECK (event_kind IS NULL OR length(event_kind) BETWEEN 1 AND 128),
  event_cursor INTEGER CHECK (event_cursor IS NULL OR event_cursor >= 0),
  once_at TEXT CHECK (once_at IS NULL OR length(once_at) = 24),
  interval_minutes INTEGER CHECK (
    interval_minutes IS NULL OR interval_minutes BETWEEN 1 AND 527040
  ),
  interval_start TEXT CHECK (interval_start IS NULL OR length(interval_start) = 24),
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  agent_id TEXT REFERENCES agents(agent_id) ON DELETE RESTRICT,
  connection_id TEXT REFERENCES connections(connection_id) ON DELETE RESTRICT,
  executor TEXT CHECK (executor IS NULL OR length(executor) BETWEEN 1 AND 64),
  mode TEXT NOT NULL DEFAULT 'new' CHECK (
    mode IN ('new', 'continue')
    AND (mode = 'new' OR agent_id IS NOT NULL OR session_id IS NOT NULL)
  ),
  model TEXT CHECK (model IS NULL OR length(model) >= 1),
  prompt TEXT NOT NULL CHECK (length(prompt) >= 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled', 'paused')),
  next_fire_at TEXT,
  confirmed_by TEXT NOT NULL CHECK (length(confirmed_by) >= 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  precheck_json TEXT CHECK (
    precheck_json IS NULL OR (
      json_valid(precheck_json) AND json_type(precheck_json) = 'object'
      AND length(precheck_json) <= 65536
    )
  ),
  session_id TEXT CHECK (session_id IS NULL OR length(session_id) >= 1),
  CHECK (session_id IS NULL OR mode = 'continue'),
  CHECK ((cron_expression IS NULL) = (time_zone IS NULL)),
  CHECK ((event_kind IS NULL) = (event_cursor IS NULL)),
  CHECK ((interval_minutes IS NULL) = (interval_start IS NULL)),
  CHECK (
    (cron_expression IS NOT NULL) + (event_kind IS NOT NULL)
    + (once_at IS NOT NULL) + (interval_minutes IS NOT NULL) = 1
  ),
  CHECK ((state = 'active' AND event_kind IS NULL) = (next_fire_at IS NOT NULL)),
  CHECK (
    (agent_id IS NULL AND session_id IS NULL)
    = (connection_id IS NOT NULL OR executor IS NOT NULL)
  ),
  CHECK (model IS NULL OR connection_id IS NOT NULL)
) STRICT;

INSERT INTO routines_v138(sequence, routine_id, name, cron_expression,
  time_zone, event_kind, event_cursor, once_at, interval_minutes,
  interval_start, project_id, agent_id, connection_id, executor, mode, model,
  prompt, state, next_fire_at, confirmed_by, revision, created_at, updated_at,
  precheck_json)
SELECT sequence, routine_id, name, cron_expression, time_zone, event_kind,
  event_cursor, once_at, interval_minutes, interval_start, project_id,
  agent_id, connection_id, executor, mode, model, prompt, state, next_fire_at,
  confirmed_by, revision, created_at, updated_at, precheck_json
FROM routines;

DROP TABLE routines;
ALTER TABLE routines_v138 RENAME TO routines;

CREATE INDEX routines_due ON routines(next_fire_at) WHERE state = 'active';
CREATE INDEX routines_project_state ON routines(project_id, state);

CREATE TRIGGER routines_definition_immutable
BEFORE UPDATE OF routine_id, name, connection_id, executor, mode, model,
  confirmed_by, created_at, precheck_json
ON routines
BEGIN SELECT RAISE(ABORT, 'A routine definition is immutable'); END;
CREATE TRIGGER routines_precheck_time_only BEFORE INSERT ON routines
WHEN NEW.precheck_json IS NOT NULL AND NEW.event_kind IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'An event routine has no precheck'); END;
CREATE TRIGGER routines_precheck_time_only_update
BEFORE UPDATE OF event_kind ON routines
WHEN NEW.precheck_json IS NOT NULL AND NEW.event_kind IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'An event routine has no precheck'); END;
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
    CHECK (trigger_kind IN ('cron', 'event', 'manual', 'webhook')),
  scheduled_at TEXT NOT NULL,
  missed INTEGER CHECK (missed IS NULL OR missed >= 1),
  event_id TEXT CHECK (
    event_id IS NULL OR (length(event_id) = 32 AND substr(event_id, 1, 6) = 'event_')
  ),
  outcome TEXT NOT NULL CHECK (
    outcome IN ('failed', 'launching', 'skipped', 'started')
  ),
  reason TEXT CHECK (reason IS NULL OR reason IN (
    'agent_disabled', 'connection_disabled', 'held',
    'home_session_unavailable', 'launch_failed', 'outcome_unknown', 'overlap',
    'precheck_failed', 'precheck_skipped', 'precheck_timeout',
    'precheck_unconfirmed', 'routine_not_active', 'saturated',
    'workspace_unavailable'
  )),
  session_id TEXT,
  turn_id TEXT,
  recorded_at TEXT NOT NULL,
  claimed_at TEXT,
  updated_at TEXT NOT NULL,
  CHECK ((outcome IN ('failed', 'skipped')) = (reason IS NOT NULL)),
  CHECK (outcome <> 'skipped' OR (
    reason IN ('overlap', 'precheck_skipped') AND session_id IS NULL
  )),
  CHECK (outcome <> 'failed' OR reason <> 'precheck_skipped'),
  CHECK (outcome <> 'started' OR (session_id IS NOT NULL AND turn_id IS NOT NULL)),
  CHECK (turn_id IS NULL OR session_id IS NOT NULL),
  CHECK (trigger_kind IN ('cron', 'event') OR missed IS NULL),
  CHECK ((trigger_kind = 'event') = (event_id IS NOT NULL)),
  CHECK (claimed_at IS NULL OR trigger_kind IN ('manual', 'webhook')),
  CHECK (trigger_kind IN ('cron', 'event') OR claimed_at IS NOT NULL OR (
    outcome = 'launching' AND session_id IS NULL
  ))
) STRICT;

INSERT INTO routine_fires(sequence, fire_id, routine_id, trigger_kind,
  scheduled_at, missed, event_id, outcome, reason, session_id, turn_id,
  recorded_at, claimed_at, updated_at)
SELECT sequence, fire_id, routine_id, trigger_kind, scheduled_at, missed,
  event_id, outcome, reason, session_id, turn_id, recorded_at, claimed_at,
  updated_at
FROM routine_fires_held ORDER BY sequence;
DROP TABLE routine_fires_held;

CREATE UNIQUE INDEX routine_fires_slot ON routine_fires(routine_id, scheduled_at)
  WHERE trigger_kind = 'cron';
CREATE UNIQUE INDEX routine_fires_event ON routine_fires(routine_id, event_id)
  WHERE trigger_kind = 'event';
CREATE INDEX routine_fires_recent ON routine_fires(routine_id, sequence);
CREATE INDEX routine_fires_session ON routine_fires(session_id)
  WHERE session_id IS NOT NULL;
CREATE INDEX routine_fires_unclaimed ON routine_fires(sequence)
  WHERE trigger_kind IN ('manual', 'webhook') AND claimed_at IS NULL;

CREATE TRIGGER routine_fires_identity_immutable
BEFORE UPDATE OF fire_id, routine_id, trigger_kind, scheduled_at, missed,
  event_id, recorded_at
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

CREATE TABLE routine_triggers (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_id TEXT UNIQUE NOT NULL CHECK (
    length(trigger_id) = 40 AND substr(trigger_id, 1, 8) = 'trigger_'
    AND substr(trigger_id, 9) NOT GLOB '*[^a-f0-9]*'
  ),
  routine_id TEXT NOT NULL REFERENCES routines(routine_id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled')),
  filters_json TEXT NOT NULL CHECK (length(filters_json) <= 4096),
  rate_per_minute INTEGER NOT NULL CHECK (rate_per_minute BETWEEN 1 AND 60),
  confirmed_by TEXT NOT NULL CHECK (length(confirmed_by) >= 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX routine_triggers_by_routine ON routine_triggers(routine_id, sequence);

CREATE TRIGGER routine_triggers_definition_immutable
BEFORE UPDATE OF trigger_id, routine_id, filters_json, rate_per_minute,
  confirmed_by, created_at
ON routine_triggers
BEGIN SELECT RAISE(ABORT, 'A routine trigger definition is immutable'); END;
CREATE TRIGGER routine_triggers_disable_final BEFORE UPDATE OF state
ON routine_triggers
WHEN OLD.state = 'disabled' AND NEW.state <> 'disabled'
BEGIN SELECT RAISE(ABORT, 'A disabled routine trigger stays disabled'); END;
CREATE TRIGGER routine_triggers_retained BEFORE DELETE ON routine_triggers
BEGIN SELECT RAISE(ABORT, 'Routine triggers are disabled, never deleted'); END;

INSERT INTO routine_triggers(sequence, trigger_id, routine_id, state,
  filters_json, rate_per_minute, confirmed_by, revision, created_at, updated_at)
SELECT sequence, trigger_id, routine_id, state, filters_json, rate_per_minute,
  confirmed_by, revision, created_at, updated_at
FROM routine_triggers_held ORDER BY sequence;
DROP TABLE routine_triggers_held;

CREATE TABLE routine_trigger_calls (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_id TEXT NOT NULL REFERENCES routine_triggers(trigger_id)
    ON DELETE RESTRICT,
  signature_digest TEXT NOT NULL CHECK (
    length(signature_digest) = 64
    AND signature_digest NOT GLOB '*[^a-f0-9]*'
  ),
  idempotency_key TEXT CHECK (
    idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128
  ),
  outcome TEXT NOT NULL CHECK (outcome IN ('filtered', 'fired')),
  fire_id TEXT REFERENCES routine_fires(fire_id) ON DELETE RESTRICT,
  received_at TEXT NOT NULL,
  CHECK ((outcome = 'fired') = (fire_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX routine_trigger_calls_replay
  ON routine_trigger_calls(trigger_id, signature_digest);
CREATE UNIQUE INDEX routine_trigger_calls_dedupe
  ON routine_trigger_calls(trigger_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX routine_trigger_calls_recent
  ON routine_trigger_calls(trigger_id, received_at);

INSERT INTO routine_trigger_calls(sequence, trigger_id, signature_digest,
  idempotency_key, outcome, fire_id, received_at)
SELECT sequence, trigger_id, signature_digest, idempotency_key, outcome,
  fire_id, received_at
FROM routine_trigger_calls_held ORDER BY sequence;
DROP TABLE routine_trigger_calls_held;
`;
