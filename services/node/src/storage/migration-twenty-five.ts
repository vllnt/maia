export const migrationTwentyFiveSql = `
CREATE TABLE voice_pi_relays (
  command_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL CHECK (
    length(actor_id) BETWEEN 1 AND 128
    AND actor_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  request_digest TEXT NOT NULL CHECK (
    length(request_digest) = 64 AND request_digest NOT GLOB '*[^a-f0-9]*'
  ),
  input_digest TEXT NOT NULL CHECK (
    length(input_digest) = 64 AND input_digest NOT GLOB '*[^a-f0-9]*'
  ),
  workspace_id TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  context_revision INTEGER NOT NULL CHECK (context_revision >= 1),
  session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  phase TEXT NOT NULL CHECK (
    phase IN ('prepared', 'dispatching', 'acknowledged', 'outcome-unknown')
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX voice_pi_relays_session_phase
ON voice_pi_relays(session_id, phase);

CREATE TRIGGER command_receipts_voice_pi_relay_reservation
BEFORE INSERT ON command_receipts
WHEN EXISTS (
  SELECT 1 FROM voice_pi_relays relay
  WHERE relay.command_id = NEW.command_id
    AND (
      relay.phase <> 'acknowledged'
      OR NEW.method <> 'voice.pi.relay'
      OR NEW.actor_id <> relay.actor_id
      OR NEW.request_digest <> relay.request_digest
      OR NEW.target_type <> 'session'
      OR NEW.target_id <> relay.session_id
    )
)
BEGIN
  SELECT RAISE(ABORT, 'voice_pi_relay_command_id_reserved');
END;
`;
