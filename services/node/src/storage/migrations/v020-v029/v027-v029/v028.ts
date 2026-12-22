export const migrationTwentyEightSql = `
UPDATE voice_pi_relays
SET phase = 'outcome-unknown'
WHERE phase IN ('prepared', 'dispatching');

CREATE TABLE voice_pi_relay_previews (
  command_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(command_id) BETWEEN 1 AND 128
    AND command_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  actor_id TEXT NOT NULL CHECK (
    length(actor_id) BETWEEN 1 AND 128
    AND actor_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  method TEXT NOT NULL CHECK (method = 'voice.pi.relay'),
  body_intent_digest TEXT NOT NULL CHECK (
    length(body_intent_digest) = 64
    AND body_intent_digest NOT GLOB '*[^a-f0-9]*'
  ),
  proof_digest TEXT UNIQUE NOT NULL CHECK (
    length(proof_digest) = 64
    AND proof_digest NOT GLOB '*[^a-f0-9]*'
  ),
  workspace_id TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  context_revision INTEGER NOT NULL CHECK (context_revision >= 1),
  session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  pi_session_id TEXT NOT NULL CHECK (
    length(pi_session_id) BETWEEN 1 AND 128
    AND pi_session_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  activation_command_id TEXT NOT NULL CHECK (
    length(activation_command_id) BETWEEN 1 AND 128
    AND activation_command_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  expires_at TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms >= 0),
  consumed_at TEXT,
  consumed_at_ms INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (consumed_at IS NULL AND consumed_at_ms IS NULL) OR
    (consumed_at IS NOT NULL AND consumed_at_ms IS NOT NULL
      AND consumed_at_ms <= expires_at_ms)
  )
) STRICT, WITHOUT ROWID;

INSERT INTO voice_pi_relay_previews(
  command_id, actor_id, method, body_intent_digest, proof_digest,
  workspace_id, workspace_revision, context_revision, session_id,
  pi_session_id, activation_command_id, expires_at, expires_at_ms,
  consumed_at, consumed_at_ms, created_at, updated_at
)
SELECT command_id, actor_id, 'voice.pi.relay', input_digest, request_digest,
  workspace_id, workspace_revision, context_revision, session_id,
  pi_session_id, 'maia_unavailable_activation', updated_at,
  CAST(strftime('%s', updated_at) AS INTEGER) * 1000,
  updated_at, CAST(strftime('%s', updated_at) AS INTEGER) * 1000,
  created_at, updated_at
FROM voice_pi_relays;

CREATE INDEX voice_pi_relay_previews_pending_expiry
ON voice_pi_relay_previews(expires_at_ms, created_at, command_id)
WHERE consumed_at_ms IS NULL;

CREATE TRIGGER command_receipts_voice_pi_relay_preview_reservation
BEFORE INSERT ON command_receipts
WHEN EXISTS (
  SELECT 1 FROM voice_pi_relay_previews preview
  WHERE preview.command_id = NEW.command_id
)
AND NOT EXISTS (
  SELECT 1 FROM voice_pi_relays relay
  WHERE relay.command_id = NEW.command_id
    AND relay.phase = 'acknowledged'
)
BEGIN
  SELECT RAISE(ABORT, 'voice_pi_relay_preview_command_id_reserved');
END;
`;
