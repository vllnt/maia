/**
 * Schedule precheck (A6b, D-333). A time routine may hold a precheck: a script
 * that runs before each time fire, inside the contained script runner, and
 * decides whether the fire runs. `routines.precheck_json` keeps its command,
 * timeout and the digest of its script files a person confirmed, as
 * immutable as the rest of the definition. A fire the precheck skips is
 * `skipped` with reason `precheck_skipped`; one it cannot run, one past its
 * timeout and one whose script changed since its confirmation fail with
 * `precheck_failed`, `precheck_timeout` and `precheck_unconfirmed`. SQLite
 * cannot relax a table constraint, so `routine_fires` is rebuilt, and
 * `routine_trigger_calls`, which references it, returns with its rows,
 * sequence and indexes, as in migration 100.
 */
export const migrationOneHundredSevenSql = `
ALTER TABLE routines ADD COLUMN precheck_json TEXT CHECK (
  precheck_json IS NULL OR (
    json_valid(precheck_json) AND json_type(precheck_json) = 'object'
    AND length(precheck_json) <= 65536
  )
);
DROP TRIGGER routines_definition_immutable;
CREATE TRIGGER routines_definition_immutable
BEFORE UPDATE OF routine_id, name, cron_expression, time_zone, event_kind,
  once_at, interval_minutes, interval_start, project_id, agent_id,
  connection_id, executor, mode, model, prompt, confirmed_by, created_at,
  precheck_json
ON routines
BEGIN SELECT RAISE(ABORT, 'A routine definition is immutable'); END;
CREATE TRIGGER routines_precheck_time_only BEFORE INSERT ON routines
WHEN NEW.precheck_json IS NOT NULL AND NEW.event_kind IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'An event routine has no precheck'); END;

CREATE TABLE routine_trigger_calls_held AS SELECT * FROM routine_trigger_calls;
CREATE TABLE routine_fires_held AS SELECT * FROM routine_fires;
DROP TABLE routine_trigger_calls;
DROP TABLE routine_fires;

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
