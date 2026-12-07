/**
 * Session triggers (SESSION-TRIGGERS A): the subscriptions of SUB-1 (v126)
 * become triggers, and their wakes become trigger fires. A trigger wakes one
 * Session when a source reports a topic on a target; code checks `source`
 * against the protocol's static source registry, so a new source adds no
 * migration. A default trigger is the one a parent that opted in holds on
 * each child (`origin = 'default'`, no fire limit, no expiry); a person's or
 * an agent's trigger has both. No Node wrote a subscription of another
 * origin, so the copy keeps the default ones alone.
 *
 * Its trigger and the event's stable key name a fire, so one event
 * fires one trigger at most once, whatever retries or restarts happen. The
 * child columns of a wake that hold a value move into `detail_json`. Every fire keeps its
 * `rowid`, outcome and `batch_key`, so a batch a send queued before the
 * upgrade retries with the same command and finds the turn it queued.
 */
export const migrationOneHundredFortyThreeSql = `
CREATE TABLE triggers (
  trigger_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(trigger_id) BETWEEN 1 AND 160),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  project_id TEXT CHECK (project_id IS NULL OR length(project_id) >= 1),
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 32),
  target_key TEXT NOT NULL CHECK (length(target_key) <= 256),
  target_json TEXT CHECK (target_json IS NULL OR (
    json_valid(target_json) AND json_type(target_json) = 'object'
    AND length(target_json) <= 1024
  )),
  topics_json TEXT NOT NULL CHECK (
    json_valid(topics_json) AND json_type(topics_json) = 'array'
    AND json_array_length(topics_json) BETWEEN 1 AND 16
  ),
  schedule_json TEXT CHECK (schedule_json IS NULL OR (
    json_valid(schedule_json) AND json_type(schedule_json) = 'object'
    AND length(schedule_json) <= 256
  )),
  delivery TEXT NOT NULL CHECK (delivery IN ('queue', 'steer')),
  origin TEXT NOT NULL CHECK (origin IN ('agent', 'person', 'default')),
  created_by TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 160),
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200),
  max_fires INTEGER CHECK (max_fires IS NULL OR max_fires BETWEEN 1 AND 100),
  fires_used INTEGER NOT NULL DEFAULT 0 CHECK (fires_used >= 0),
  expires_at TEXT,
  next_due_at TEXT,
  state TEXT NOT NULL CHECK (state IN (
    'armed', 'fired', 'expired', 'cancelled', 'failed'
  )),
  state_reason TEXT CHECK (
    state_reason IS NULL OR length(state_reason) BETWEEN 1 AND 64
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((origin = 'default') = (max_fires IS NULL)),
  CHECK (origin = 'default' OR expires_at IS NOT NULL),
  CHECK (max_fires IS NULL OR fires_used <= max_fires),
  CHECK (source <> 'session' OR target_key <> session_id)
) STRICT;

INSERT INTO triggers(trigger_id, session_id, source, target_key,
  target_json, topics_json, delivery, origin, created_by, state, created_at,
  updated_at)
SELECT 'trg_default_' || target_id, subscriber_session_id, 'session',
  target_id, json_object('sessionId', target_id), topics_json, 'queue',
  'default', 'node',
  CASE
    WHEN delivery <> 'wake' OR state = 'removed' THEN 'cancelled'
    WHEN state = 'active' THEN 'armed'
    WHEN state = 'expired' THEN 'expired'
    ELSE 'fired'
  END,
  created_at, updated_at
FROM subscriptions
WHERE origin = 'default' AND target_type = 'session'
ORDER BY rowid;

CREATE TABLE trigger_fires (
  trigger_id TEXT NOT NULL REFERENCES triggers(trigger_id) ON DELETE RESTRICT,
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 256),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  topic TEXT NOT NULL CHECK (length(topic) BETWEEN 1 AND 64),
  detail_json TEXT CHECK (detail_json IS NULL OR (
    json_valid(detail_json) AND json_type(detail_json) = 'object'
    AND length(CAST(detail_json AS BLOB)) <= 8192
  )),
  occurred_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN (
    'pending', 'delivered', 'capped', 'coalesced', 'refused'
  )),
  batch_key TEXT,
  wake_turn_id TEXT REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  refusal_code TEXT CHECK (
    refusal_code IS NULL OR length(refusal_code) BETWEEN 1 AND 64
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (trigger_id, event_key),
  CHECK ((outcome = 'delivered') = (wake_turn_id IS NOT NULL)),
  CHECK ((outcome = 'refused') = (refusal_code IS NOT NULL)),
  CHECK (outcome IN ('pending', 'delivered', 'refused') OR batch_key IS NULL)
) STRICT;

INSERT INTO trigger_fires(rowid, trigger_id, event_key, session_id, topic,
  detail_json, occurred_at, outcome, batch_key, wake_turn_id, refusal_code,
  created_at, updated_at)
SELECT wakes.rowid, 'trg_default_' || wakes.target_id, wakes.wake_key,
  wakes.parent_session_id, wakes.topic,
  json_patch('{}', json_object('reason', wakes.reason,
    'childSessionId', wakes.child_session_id,
    'childTurnId', wakes.child_turn_id, 'approvalId', wakes.approval_id,
    'turnState', wakes.turn_state, 'childNode', wakes.child_node,
    'childDetail', wakes.child_detail)),
  wakes.created_at, wakes.outcome, wakes.batch_key, wakes.wake_turn_id,
  wakes.refusal_code, wakes.created_at, wakes.updated_at
FROM subscription_wakes AS wakes
JOIN subscriptions USING (subscription_id)
WHERE subscriptions.origin = 'default'
ORDER BY wakes.rowid;

DROP TABLE subscription_wakes;
DROP TABLE subscriptions;

CREATE INDEX triggers_target ON triggers(source, target_key)
  WHERE state = 'armed';
CREATE INDEX triggers_session ON triggers(session_id, state);
CREATE INDEX triggers_project ON triggers(project_id, state)
  WHERE project_id IS NOT NULL;
CREATE INDEX triggers_due ON triggers(next_due_at)
  WHERE state = 'armed' AND next_due_at IS NOT NULL;
CREATE INDEX triggers_expiry ON triggers(expires_at)
  WHERE state = 'armed' AND expires_at IS NOT NULL;
CREATE UNIQUE INDEX triggers_default
  ON triggers(session_id, source, target_key) WHERE origin = 'default';
CREATE INDEX trigger_fires_session ON trigger_fires(session_id, outcome);
CREATE INDEX trigger_fires_pending ON trigger_fires(outcome)
  WHERE outcome = 'pending';
CREATE INDEX trigger_fires_batch ON trigger_fires(batch_key)
  WHERE batch_key IS NOT NULL;
`;
