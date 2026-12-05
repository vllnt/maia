/**
 * Event subscriptions, step one (SUB-1): the parent wakes of G3 become
 * wakes of a subscription. `subscriptions` holds what a Session subscribed
 * to; for now each is the `default` one a parent with
 * `wake_on_child_settle = 1` holds on each child, on the topics
 * `turn.settled`, `question` and `approval`. The child names its ID, since a
 * child has one parent.
 * The checks on target type, delivery, origin and state hold the closed sets
 * of the subscription design, so a later target adds rows, not a rebuild of
 * a table that wake rows reference.
 *
 * The backfill gives a default subscription to every child of an opted-in
 * parent on this Node, to every linked child on another Node whose parent
 * here opted in, and to every child a wake row names. Then
 * `session_child_wakes` is rebuilt as `subscription_wakes`, adding the
 * subscription, its target and the topic, and keeping what v125 added for a
 * child on another Node: no foreign key to the child, its turn or its
 * request, and its `child_node` and `child_detail`. Every row keeps its
 * `rowid`, its
 * outcome and its `batch_key`, so a batch a send queued before the upgrade
 * retries with the same command and finds the turn it queued.
 */
export const migrationOneHundredTwentySixSql = `
CREATE TABLE subscriptions (
  subscription_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(subscription_id) BETWEEN 1 AND 160),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  subscriber_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  target_type TEXT NOT NULL CHECK (target_type IN (
    'session', 'pr-link', 'routine', 'secret-request', 'mailbox', 'timer',
    'project-page'
  )),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 128),
  topics_json TEXT NOT NULL CHECK (
    json_valid(topics_json) AND json_type(topics_json) = 'array'
    AND json_array_length(topics_json) BETWEEN 1 AND 16
  ),
  delivery TEXT NOT NULL CHECK (delivery IN ('wake', 'inbox', 'none')),
  origin TEXT NOT NULL CHECK (origin IN ('explicit', 'default')),
  state TEXT NOT NULL CHECK (state IN (
    'active', 'expired', 'exhausted', 'ended', 'removed'
  )),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (target_type <> 'session' OR target_id <> subscriber_session_id)
) STRICT;

CREATE UNIQUE INDEX subscriptions_default
  ON subscriptions(subscriber_session_id, target_type, target_id)
  WHERE origin = 'default';
CREATE INDEX subscriptions_target
  ON subscriptions(target_type, target_id, state);
CREATE INDEX subscriptions_subscriber
  ON subscriptions(subscriber_session_id, state);

INSERT INTO subscriptions(subscription_id, revision, subscriber_session_id,
  target_type, target_id, topics_json, delivery, origin, state, created_at,
  updated_at)
SELECT 'subscription_default_' || sessions.session_id, 1, parent.session_id,
  'session', sessions.session_id, '["turn.settled","question","approval"]',
  'wake', 'default', 'active', sessions.created_at, sessions.created_at
FROM sessions JOIN sessions AS parent ON parent.session_id = COALESCE(
    (SELECT parent_session_id FROM session_lineage
      WHERE session_id = sessions.session_id),
    (SELECT parent_session_id FROM session_spawns
      WHERE child_session_id = sessions.session_id),
    (SELECT parent_session_id FROM session_delegations
      WHERE child_session_id = sessions.session_id))
WHERE parent.wake_on_child_settle = 1
  AND parent.session_id <> sessions.session_id
ORDER BY sessions.rowid;

INSERT INTO subscriptions(subscription_id, revision, subscriber_session_id,
  target_type, target_id, topics_json, delivery, origin, state, created_at,
  updated_at)
SELECT 'subscription_default_' || r.child_session_id, 1, r.parent_session_id,
  'session', r.child_session_id, '["turn.settled","question","approval"]',
  'wake', 'default', 'active', r.linked_at, r.linked_at
FROM session_remote_children r
JOIN sessions AS parent ON parent.session_id = r.parent_session_id
WHERE r.state = 'linked' AND parent.wake_on_child_settle = 1
  AND r.parent_session_id <> r.child_session_id
ORDER BY r.linked_at, r.child_session_id
ON CONFLICT DO NOTHING;

INSERT INTO subscriptions(subscription_id, revision, subscriber_session_id,
  target_type, target_id, topics_json, delivery, origin, state, created_at,
  updated_at)
SELECT 'subscription_default_' || child_session_id, 1, parent_session_id,
  'session', child_session_id, '["turn.settled","question","approval"]',
  'wake', 'default', 'active', MIN(created_at), MIN(created_at)
FROM session_child_wakes WHERE true
GROUP BY child_session_id, parent_session_id
ON CONFLICT DO NOTHING;

CREATE TABLE subscription_wakes (
  wake_key TEXT PRIMARY KEY NOT NULL,
  subscription_id TEXT NOT NULL
    REFERENCES subscriptions(subscription_id) ON DELETE RESTRICT,
  target_type TEXT NOT NULL CHECK (target_type = 'session'),
  target_id TEXT NOT NULL,
  topic TEXT NOT NULL CHECK (topic IN ('turn.settled', 'question', 'approval')),
  reason TEXT NOT NULL CHECK (reason IN ('turn', 'question', 'approval')),
  child_turn_id TEXT,
  approval_id TEXT,
  child_session_id TEXT NOT NULL CHECK (length(child_session_id) > 0),
  child_node TEXT CHECK (child_node IS NULL OR (
    length(child_node) BETWEEN 1 AND 63
    AND child_node NOT GLOB '*[^a-z0-9-]*'
    AND child_node NOT GLOB '-*'
  )),
  child_detail TEXT CHECK (child_detail IS NULL OR (
    child_node IS NOT NULL AND length(CAST(child_detail AS BLOB)) <= 2048
  )),
  parent_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  turn_state TEXT CHECK (turn_state IS NULL OR turn_state IN (
    'completed', 'failed', 'interrupted', 'outcome-unknown'
  )),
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
  CHECK (child_session_id <> parent_session_id),
  CHECK (target_id = child_session_id),
  CHECK (topic = CASE reason WHEN 'turn' THEN 'turn.settled' ELSE reason END),
  CHECK ((reason = 'turn') = (child_turn_id IS NOT NULL)),
  CHECK ((reason = 'turn') = (turn_state IS NOT NULL)),
  CHECK ((reason = 'turn') = (approval_id IS NULL)),
  CHECK (wake_key = coalesce(child_turn_id, approval_id)),
  CHECK ((outcome = 'delivered') = (wake_turn_id IS NOT NULL)),
  CHECK ((outcome = 'refused') = (refusal_code IS NOT NULL)),
  CHECK (outcome IN ('pending', 'delivered', 'refused') OR batch_key IS NULL)
) STRICT;

INSERT INTO subscription_wakes(rowid, wake_key, subscription_id, target_type,
  target_id, topic, reason, child_turn_id, approval_id, child_session_id,
  child_node, child_detail, parent_session_id, turn_state, outcome,
  batch_key, wake_turn_id, refusal_code, created_at, updated_at)
SELECT rowid, wake_key, 'subscription_default_' || child_session_id,
  'session', child_session_id,
  CASE reason WHEN 'turn' THEN 'turn.settled' ELSE reason END, reason,
  child_turn_id, approval_id, child_session_id, child_node, child_detail,
  parent_session_id, turn_state, outcome, batch_key, wake_turn_id, refusal_code, created_at, updated_at
FROM session_child_wakes ORDER BY rowid;

DROP TABLE session_child_wakes;

CREATE INDEX subscription_wakes_parent
  ON subscription_wakes(parent_session_id, outcome);
CREATE INDEX subscription_wakes_pending
  ON subscription_wakes(outcome) WHERE outcome = 'pending';
CREATE INDEX subscription_wakes_batch
  ON subscription_wakes(batch_key) WHERE batch_key IS NOT NULL;
CREATE INDEX subscription_wakes_subscription
  ON subscription_wakes(subscription_id);
`;
