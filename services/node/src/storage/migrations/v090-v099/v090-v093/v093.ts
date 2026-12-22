/**
 * Signed inbound triggers for Routines. `routine_triggers` holds one signed
 * ingress per row: its filters and rate cap, never its signing secret, which
 * the Node's secret store keeps. `routine_trigger_calls` records each
 * authenticated call by the digest of its signature and its optional
 * idempotency key, so a replay or a repeated key fires nothing twice, and the
 * rate cap counts the last minute of calls.
 *
 * A webhook fire waits unclaimed for the scheduler's claim as a manual fire
 * does, so SQLite, which cannot relax a table constraint, gets `routine_fires`
 * rebuilt, as in migration 85, with `webhook` as a third trigger kind and the
 * claim rule stated as "anything but cron".
 */
export const migrationNinetyThreeSql = `
CREATE TABLE routine_fires_v93 (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  fire_id TEXT UNIQUE NOT NULL CHECK (
    length(fire_id) = 37 AND substr(fire_id, 1, 5) = 'fire_'
    AND substr(fire_id, 6) NOT GLOB '*[^a-f0-9]*'
  ),
  routine_id TEXT NOT NULL REFERENCES routines(routine_id) ON DELETE RESTRICT,
  trigger_kind TEXT NOT NULL DEFAULT 'cron'
    CHECK (trigger_kind IN ('cron', 'manual', 'webhook')),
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
  CHECK (claimed_at IS NULL OR trigger_kind <> 'cron'),
  CHECK (trigger_kind = 'cron' OR claimed_at IS NOT NULL OR (
    outcome = 'launching' AND session_id IS NULL
  ))
) STRICT;

INSERT INTO routine_fires_v93(sequence, fire_id, routine_id, trigger_kind,
  scheduled_at, missed, outcome, reason, session_id, turn_id, recorded_at,
  claimed_at, updated_at)
SELECT sequence, fire_id, routine_id, trigger_kind, scheduled_at, missed,
  outcome, reason, session_id, turn_id, recorded_at, claimed_at, updated_at
FROM routine_fires ORDER BY sequence;

DROP TABLE routine_fires;
ALTER TABLE routine_fires_v93 RENAME TO routine_fires;

CREATE UNIQUE INDEX routine_fires_slot ON routine_fires(routine_id, scheduled_at)
  WHERE trigger_kind = 'cron';
CREATE INDEX routine_fires_recent ON routine_fires(routine_id, sequence);
CREATE INDEX routine_fires_session ON routine_fires(session_id)
  WHERE session_id IS NOT NULL;
CREATE INDEX routine_fires_unclaimed ON routine_fires(sequence)
  WHERE trigger_kind <> 'cron' AND claimed_at IS NULL;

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
`;
