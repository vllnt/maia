/**
 * Outbound webhooks (D-203). A webhook belongs to the actor who added it and
 * keeps its place in the event journal; each event it accepts becomes one
 * delivery row with a body of metadata, retried until it lands or parks. Nothing here stores a secret:
 * the hook names an environment variable. Removal keeps the webhook row as
 * evidence and deletes its deliveries. A preview holds the one open
 * proof of an actor's command in the two-phase change.
 */
export const migrationEightyTwoSql = `
CREATE TABLE webhooks (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id TEXT UNIQUE NOT NULL CHECK (
    length(webhook_id) = 37 AND substr(webhook_id, 1, 5) = 'hook_'
    AND substr(webhook_id, 6) NOT GLOB '*[^a-f0-9]*'
  ),
  actor_id TEXT NOT NULL,
  spec_json TEXT NOT NULL CHECK (json_valid(spec_json) AND length(spec_json) <= 16384),
  state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  cursor TEXT NOT NULL,
  start_sequence INTEGER NOT NULL DEFAULT 0 CHECK (start_sequence >= 0),
  dropped_parked INTEGER NOT NULL DEFAULT 0 CHECK (dropped_parked >= 0),
  gap_oldest TEXT,
  gap_resets INTEGER NOT NULL DEFAULT 0 CHECK (gap_resets >= 0),
  last_error_class TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX webhooks_state ON webhooks(state, sequence);

CREATE TABLE webhook_deliveries (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id TEXT UNIQUE NOT NULL,
  webhook_id TEXT NOT NULL REFERENCES webhooks(webhook_id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN ('pending', 'in_flight', 'retry', 'delivered', 'dead', 'denied', 'expired')
  ),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  next_attempt_at TEXT,
  error_class TEXT,
  body_json TEXT CHECK (body_json IS NULL OR (json_valid(body_json) AND length(CAST(body_json AS BLOB)) <= 8192)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (webhook_id, event_id)
) STRICT;
CREATE INDEX webhook_deliveries_due ON webhook_deliveries(state, next_attempt_at);
CREATE INDEX webhook_deliveries_hook ON webhook_deliveries(webhook_id, sequence);

CREATE TABLE webhook_approvals (
  webhook_id TEXT NOT NULL REFERENCES webhooks(webhook_id) ON DELETE RESTRICT,
  approval_id TEXT NOT NULL,
  PRIMARY KEY (webhook_id, approval_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE webhook_previews (
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  proof_digest TEXT UNIQUE NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, command_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX webhook_previews_expiry ON webhook_previews(expires_at);
`;
