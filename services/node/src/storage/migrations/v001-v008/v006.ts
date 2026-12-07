import {
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_RESPONSE_BYTES,
} from "@maiaos/protocol";

export const migrationSixSql = `
CREATE TABLE session_turns (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id TEXT UNIQUE NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  state TEXT NOT NULL CHECK (
    state IN (
      'queued', 'dispatching', 'running', 'completed', 'failed',
      'outcome-unknown', 'interrupted'
    )
  ),
  input_text TEXT NOT NULL CHECK (
    length(CAST(input_text AS BLOB)) BETWEEN 1 AND ${String(MAX_TURN_INPUT_BYTES)}
  ),
  runtime_turn_id TEXT,
  response_text TEXT,
  token_usage_json TEXT CHECK (
    token_usage_json IS NULL OR json_valid(token_usage_json)
  ),
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'approval_required', 'output_limit_exceeded', 'protocol_invalid',
      'repository_changed', 'runtime_exited', 'runtime_failed',
      'turn_deadline_exceeded', 'turn_rejected'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  session_revision INTEGER NOT NULL CHECK (session_revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('queued', 'dispatching') AND runtime_turn_id IS NULL AND
      response_text IS NULL AND token_usage_json IS NULL AND
      failure_reason IS NULL) OR
    (state = 'running' AND runtime_turn_id IS NOT NULL AND
      response_text IS NULL AND token_usage_json IS NULL AND
      failure_reason IS NULL) OR
    (state = 'completed' AND runtime_turn_id IS NOT NULL AND
      response_text IS NOT NULL AND
      length(CAST(response_text AS BLOB)) <= ${String(MAX_TURN_RESPONSE_BYTES)} AND
      failure_reason IS NULL) OR
    (state = 'failed' AND response_text IS NULL AND
      token_usage_json IS NULL AND failure_reason IS NOT NULL AND
      failure_reason IN (
        'approval_required', 'repository_changed', 'runtime_failed',
        'turn_rejected'
      )) OR
    (state = 'outcome-unknown' AND response_text IS NULL AND
      token_usage_json IS NULL AND failure_reason IS NOT NULL AND
      failure_reason IN (
        'output_limit_exceeded', 'protocol_invalid', 'runtime_exited',
        'turn_deadline_exceeded'
      )) OR
    (state = 'interrupted' AND runtime_turn_id IS NOT NULL AND
      response_text IS NULL AND token_usage_json IS NULL AND
      failure_reason IS NULL)
  )
) STRICT;

CREATE INDEX session_turns_session_sequence
ON session_turns (session_id, sequence);

CREATE INDEX session_turns_state_sequence
ON session_turns (state, sequence);

CREATE UNIQUE INDEX session_turns_one_active_per_session
ON session_turns (session_id) WHERE state IN ('dispatching', 'running');
`;
