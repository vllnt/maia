import {
  MAX_LIVE_TERMINALS,
  MAX_RETAINED_INACTIVE_TERMINALS,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_MUTATION_SEQUENCE,
  MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
  MAX_TERMINAL_SCROLLBACK_BYTES,
  MAX_TERMINAL_SCROLLBACK_LINES,
} from "@maiaos/protocol";

/** The live terminal generations and sessions, with the session triggers. */
export const sessionsSql = `
CREATE TABLE terminal_live_generations (
  terminal_id TEXT NOT NULL
    REFERENCES terminals(terminal_id) ON DELETE RESTRICT,
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  cleanup_state TEXT NOT NULL CHECK (
    cleanup_state IN ('pending', 'known_identity_members_complete', 'unknown')
  ),
  cleanup_reason TEXT CHECK (
    cleanup_reason IS NULL OR cleanup_reason IN (
      'cleanup_deadline', 'containment_lost', 'host_failed',
      'identity_observation_lost', 'native_acknowledgement_lost',
      'node_restarted'
    )
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (terminal_id, generation),
  CHECK (
    (cleanup_state = 'unknown' AND cleanup_reason IS NOT NULL) OR
    (cleanup_state <> 'unknown' AND cleanup_reason IS NULL)
  )
) STRICT, WITHOUT ROWID;

CREATE TABLE terminal_live_sessions (
  terminal_id TEXT PRIMARY KEY NOT NULL
    REFERENCES terminals(terminal_id) ON DELETE RESTRICT,
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  state TEXT NOT NULL CHECK (
    state IN ('creating', 'running', 'closing', 'restarting', 'exited', 'disconnected')
  ),
  cleanup_state TEXT NOT NULL CHECK (
    cleanup_state IN ('pending', 'known_identity_members_complete', 'unknown')
  ),
  cleanup_reason TEXT CHECK (
    cleanup_reason IS NULL OR cleanup_reason IN (
      'cleanup_deadline', 'containment_lost', 'host_failed',
      'identity_observation_lost', 'native_acknowledgement_lost',
      'node_restarted'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  event_head INTEGER NOT NULL DEFAULT 0 CHECK (event_head >= 0),
  chunk_head INTEGER NOT NULL DEFAULT 0 CHECK (chunk_head >= 0),
  mutation_head INTEGER NOT NULL DEFAULT 0 CHECK (
    mutation_head BETWEEN 0 AND ${String(MAX_TERMINAL_MUTATION_SEQUENCE)}
  ),
  native_operation_head INTEGER NOT NULL DEFAULT 0 CHECK (
    native_operation_head BETWEEN 0 AND ${String(MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE)}
  ),
  columns INTEGER NOT NULL CHECK (columns BETWEEN 2 AND 500),
  rows INTEGER NOT NULL CHECK (rows BETWEEN 2 AND 300),
  retained_bytes INTEGER NOT NULL DEFAULT 0 CHECK (
    retained_bytes BETWEEN 0 AND ${String(MAX_TERMINAL_SCROLLBACK_BYTES)}
  ),
  retained_lines INTEGER NOT NULL DEFAULT 0 CHECK (
    retained_lines BETWEEN 0 AND ${String(MAX_TERMINAL_SCROLLBACK_LINES)}
  ),
  exit_code INTEGER,
  exit_signal TEXT CHECK (
    exit_signal IS NULL OR exit_signal IN (
      'hangup', 'interrupt', 'kill', 'terminate', 'unknown'
    )
  ),
  exit_observed_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT,
  CHECK (
    (cleanup_state = 'unknown' AND cleanup_reason IS NOT NULL) OR
    (cleanup_state <> 'unknown' AND cleanup_reason IS NULL)
  ),
  CHECK (
    (state IN ('creating', 'running', 'closing') AND cleanup_state = 'pending') OR
    (state = 'restarting' AND cleanup_state IN ('pending', 'known_identity_members_complete')) OR
    (state = 'disconnected' AND cleanup_state = 'unknown') OR
    state = 'exited'
  ),
  CHECK (
    (state = 'exited' AND exit_observed_at IS NOT NULL) OR
    (state = 'disconnected' AND (
      (exit_code IS NULL AND exit_signal IS NULL AND exit_observed_at IS NULL) OR
      exit_observed_at IS NOT NULL
    )) OR
    (state NOT IN ('exited', 'disconnected') AND exit_code IS NULL
      AND exit_signal IS NULL AND exit_observed_at IS NULL)
  )
) STRICT;

CREATE TRIGGER terminal_live_sessions_admit
BEFORE INSERT ON terminal_live_sessions
BEGIN
  SELECT CASE WHEN NOT (
    NEW.generation = 1 AND NEW.state = 'creating'
    AND NEW.cleanup_state = 'pending' AND NEW.cleanup_reason IS NULL
    AND NEW.revision = 1 AND NEW.event_head = 0 AND NEW.chunk_head = 0
    AND NEW.mutation_head = 0 AND NEW.native_operation_head = 0
    AND NEW.deleted_at IS NULL
  ) THEN RAISE(ABORT, 'terminal_live_initial_state_invalid') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_sessions
    WHERE state IN ('creating', 'running', 'closing', 'restarting')
      OR cleanup_state IN ('pending', 'unknown')
  ) >= ${String(MAX_LIVE_TERMINALS)}
  THEN RAISE(ABORT, 'terminal_live_global_limit') END;
  SELECT CASE WHEN NEW.state = 'exited'
    AND NEW.cleanup_state = 'known_identity_members_complete'
    AND NEW.deleted_at IS NULL
    AND (
      SELECT COUNT(*) FROM terminal_live_sessions
      WHERE state = 'exited'
        AND cleanup_state = 'known_identity_members_complete'
        AND deleted_at IS NULL
    ) >= ${String(MAX_RETAINED_INACTIVE_TERMINALS)}
  THEN RAISE(ABORT, 'terminal_live_inactive_history_limit') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminals
    WHERE terminal_id = NEW.terminal_id AND platform = 'darwin'
      AND state = 'unavailable'
      AND unavailability_code = 'terminal_containment_unsupported'
      AND revision = 1 AND chunk_head = 0
  ) THEN RAISE(ABORT, 'terminal_live_base_identity_invalid') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM orchestration_runs WHERE terminal_id = NEW.terminal_id
  ) THEN RAISE(ABORT, 'terminal_live_orchestration_ineligible') END;
END;

CREATE TRIGGER terminal_live_sessions_lifecycle_update
BEFORE UPDATE OF state, cleanup_state, cleanup_reason ON terminal_live_sessions
WHEN NEW.generation = OLD.generation AND (
  NEW.state <> OLD.state OR NEW.cleanup_state <> OLD.cleanup_state
  OR NEW.cleanup_reason IS NOT OLD.cleanup_reason
)
BEGIN
  SELECT CASE WHEN NOT (
    (OLD.state = 'creating' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'running' AND NEW.cleanup_state = 'pending') OR
    (OLD.state = 'creating' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'disconnected' AND NEW.cleanup_state = 'unknown') OR
    (OLD.state = 'creating' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'exited'
      AND NEW.cleanup_state = 'known_identity_members_complete') OR
    (OLD.state = 'running' AND OLD.cleanup_state = 'pending'
      AND NEW.state IN ('closing', 'restarting')
      AND NEW.cleanup_state = 'pending') OR
    (OLD.state = 'running' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'exited'
      AND NEW.cleanup_state = 'pending') OR
    (OLD.state = 'running' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'disconnected' AND NEW.cleanup_state = 'unknown') OR
    (OLD.state = 'closing' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'exited'
      AND NEW.cleanup_state = 'pending') OR
    (OLD.state = 'closing' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'disconnected' AND NEW.cleanup_state = 'unknown') OR
    (OLD.state = 'restarting' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'restarting'
      AND NEW.cleanup_state = 'known_identity_members_complete') OR
    (OLD.state = 'restarting' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'disconnected' AND NEW.cleanup_state = 'unknown') OR
    (OLD.state = 'exited' AND OLD.cleanup_state = 'pending'
      AND NEW.state = 'exited'
      AND NEW.cleanup_state IN ('known_identity_members_complete', 'unknown')) OR
    (OLD.state = 'exited'
      AND OLD.cleanup_state = 'known_identity_members_complete'
      AND NEW.state = 'restarting'
      AND NEW.cleanup_state = 'known_identity_members_complete')
  ) OR NEW.revision <> OLD.revision + 1
  THEN RAISE(ABORT, 'terminal_live_lifecycle_transition_invalid') END;
  SELECT CASE WHEN OLD.state = 'creating' AND NEW.state = 'running'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.create' AND dispatch_state = 'acknowledged'
        AND acknowledgement_kind = 'process-started'
    )
  THEN RAISE(ABORT, 'terminal_live_create_acknowledgement_required') END;
  SELECT CASE WHEN OLD.state = 'running' AND NEW.state = 'closing'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.session.close'
        AND effect_phase = 'native-effect' AND dispatch_state = 'prepared'
    )
  THEN RAISE(ABORT, 'terminal_live_close_dispatch_required') END;
  SELECT CASE WHEN OLD.state <> 'restarting' AND NEW.state = 'restarting'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.session.restart' AND dispatch_state = 'prepared'
        AND (
          (OLD.state = 'running' AND effect_phase = 'source-cleanup'
            AND restart_source_cleanup_required = 1) OR
          (OLD.state = 'exited' AND effect_phase = 'target-start'
            AND restart_source_cleanup_required = 0)
        )
    )
  THEN RAISE(ABORT, 'terminal_live_restart_dispatch_required') END;
  SELECT CASE WHEN OLD.state = 'exited' AND NEW.state = 'restarting'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_generations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation + 1
        AND cleanup_state = 'pending'
    )
  THEN RAISE(ABORT, 'terminal_live_restart_target_generation_required') END;
  SELECT CASE WHEN OLD.state = 'restarting'
    AND OLD.cleanup_state = 'pending'
    AND NEW.state = 'restarting'
    AND NEW.cleanup_state = 'known_identity_members_complete'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.session.restart'
        AND effect_phase = 'source-cleanup'
        AND dispatch_state = 'attempted'
        AND source_cleanup_ack_digest IS NOT NULL
    )
  THEN RAISE(ABORT, 'terminal_live_restart_source_cleanup_ack_required') END;
  SELECT CASE WHEN OLD.state = 'creating' AND NEW.state = 'disconnected'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.create' AND dispatch_state = 'outcome_unknown'
    )
  THEN RAISE(ABORT, 'terminal_live_create_unknown_required') END;
  SELECT CASE WHEN OLD.state = 'creating' AND NEW.state = 'exited'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.create' AND dispatch_state = 'outcome_unknown'
        AND effect_phase = 'native-effect'
        AND mutation_sequence = 1 AND native_operation_sequence = 1
        AND unknown_reason = 'native_acknowledgement_lost'
        AND acknowledgement_command_id IS NULL
        AND acknowledgement_kind IS NULL
        AND acknowledgement_digest IS NULL
    )
  THEN RAISE(ABORT, 'terminal_live_create_cleanup_required') END;
  SELECT CASE WHEN OLD.state = 'closing' AND NEW.state = 'disconnected'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.session.close'
        AND dispatch_state = 'outcome_unknown'
    )
  THEN RAISE(ABORT, 'terminal_live_close_unknown_required') END;
  SELECT CASE WHEN OLD.state = 'restarting'
    AND OLD.cleanup_state = 'pending' AND NEW.state = 'disconnected'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.session.restart'
        AND effect_phase = 'source-cleanup'
        AND dispatch_state = 'outcome_unknown'
    )
  THEN RAISE(ABORT, 'terminal_live_restart_source_unknown_required') END;
END;

CREATE TRIGGER terminal_live_sessions_bound_inactive_update
BEFORE UPDATE OF state, cleanup_state, deleted_at ON terminal_live_sessions
WHEN NEW.state = 'exited'
  AND NEW.cleanup_state = 'known_identity_members_complete'
  AND NEW.deleted_at IS NULL
  AND NOT (
    OLD.state = 'exited'
    AND OLD.cleanup_state = 'known_identity_members_complete'
    AND OLD.deleted_at IS NULL
  )
BEGIN
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_sessions
    WHERE state = 'exited'
      AND cleanup_state = 'known_identity_members_complete'
      AND deleted_at IS NULL
  ) >= ${String(MAX_RETAINED_INACTIVE_TERMINALS)}
  THEN RAISE(ABORT, 'terminal_live_inactive_history_limit') END;
END;
`;
