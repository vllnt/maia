/** The generation triggers, the session generation sync and the run guards. */
export const generationTriggersSql = `
CREATE TRIGGER terminal_live_generations_admit
BEFORE INSERT ON terminal_live_generations
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM orchestration_runs WHERE terminal_id = NEW.terminal_id
  ) THEN RAISE(ABORT, 'terminal_live_orchestration_ineligible') END;
  SELECT CASE WHEN (
    (NOT EXISTS (
      SELECT 1 FROM terminal_live_generations
      WHERE terminal_id = NEW.terminal_id
    ) AND NOT (
      NEW.generation = 1 AND NEW.cleanup_state = 'pending'
        AND NEW.cleanup_reason IS NULL
    )) OR
    (EXISTS (
      SELECT 1 FROM terminal_live_generations
      WHERE terminal_id = NEW.terminal_id
    ) AND NOT EXISTS (
      SELECT 1 FROM terminal_live_sessions current
      JOIN terminal_live_generations previous
        ON previous.terminal_id = current.terminal_id
       AND previous.generation = current.generation
      WHERE current.terminal_id = NEW.terminal_id
        AND NEW.generation = current.generation + 1
        AND current.state IN ('exited', 'restarting')
        AND current.cleanup_state = 'known_identity_members_complete'
        AND previous.cleanup_state = 'known_identity_members_complete'
        AND NEW.cleanup_state = 'pending' AND NEW.cleanup_reason IS NULL
        AND EXISTS (
          SELECT 1 FROM terminal_live_mutations mutation
          WHERE mutation.terminal_id = current.terminal_id
            AND mutation.generation = current.generation
            AND mutation.mutation_sequence = current.mutation_head
            AND mutation.method = 'terminal.session.restart'
            AND mutation.planned_target_generation = NEW.generation
            AND mutation.effect_phase = 'target-start'
            AND mutation.dispatch_state = 'prepared'
        )
    ))
  ) THEN RAISE(ABORT, 'terminal_live_generation_not_next') END;
END;

CREATE TRIGGER terminal_live_generations_identity_immutable
BEFORE UPDATE OF terminal_id, generation ON terminal_live_generations
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_generation_identity_immutable');
END;

CREATE TRIGGER terminal_live_generations_cleanup_monotonic
BEFORE UPDATE OF cleanup_state, cleanup_reason ON terminal_live_generations
WHEN (
  OLD.cleanup_state IN ('known_identity_members_complete', 'unknown')
  AND (
    NEW.cleanup_state <> OLD.cleanup_state OR
    NEW.cleanup_reason IS NOT OLD.cleanup_reason
  )
) OR (
  OLD.cleanup_state = 'pending'
  AND NEW.cleanup_state NOT IN (
    'pending', 'known_identity_members_complete', 'unknown'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_generation_cleanup_final');
END;

CREATE TRIGGER terminal_live_generations_identity_retained
BEFORE DELETE ON terminal_live_generations
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_generation_identity_retained');
END;

CREATE TRIGGER terminal_live_sessions_generation_advance
BEFORE UPDATE OF generation ON terminal_live_sessions
WHEN NEW.generation <> OLD.generation
BEGIN
  SELECT CASE WHEN NOT (
    NEW.generation = OLD.generation + 1
    AND OLD.state = 'restarting'
    AND OLD.cleanup_state = 'known_identity_members_complete'
    AND NEW.revision = OLD.revision + 1
    AND EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND mutation_sequence = OLD.mutation_head
        AND method = 'terminal.session.restart'
        AND planned_target_generation = NEW.generation
        AND effect_phase = 'target-start'
        AND (
          (dispatch_state = 'acknowledged'
            AND acknowledgement_kind = 'process-started'
            AND NEW.state = 'running' AND NEW.cleanup_state = 'pending'
            AND NEW.cleanup_reason IS NULL) OR
          (dispatch_state = 'outcome_unknown'
            AND unknown_reason = 'native_acknowledgement_lost'
            AND NEW.state = 'disconnected' AND NEW.cleanup_state = 'unknown'
            AND NEW.cleanup_reason = 'native_acknowledgement_lost')
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_observers
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
    )
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_controller_requests
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND state IN ('pending', 'ready')
    )
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_controller_leases
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND state = 'active'
    )
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_mutations
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND dispatch_state IN ('prepared', 'dispatching', 'attempted')
    )
  ) THEN RAISE(ABORT, 'terminal_live_generation_advance_invalid') END;
END;

CREATE TRIGGER terminal_live_sessions_sync_generation_insert
AFTER INSERT ON terminal_live_sessions
BEGIN
  UPDATE terminal_live_generations
  SET cleanup_state = NEW.cleanup_state,
    cleanup_reason = NEW.cleanup_reason,
    updated_at = NEW.updated_at
  WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation;
END;

CREATE TRIGGER terminal_live_sessions_sync_generation_update
AFTER UPDATE OF cleanup_state, cleanup_reason, generation ON terminal_live_sessions
BEGIN
  UPDATE terminal_live_generations
  SET cleanup_state = NEW.cleanup_state,
    cleanup_reason = NEW.cleanup_reason,
    updated_at = NEW.updated_at
  WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation;
END;

CREATE TRIGGER terminal_live_sessions_identity_immutable
BEFORE UPDATE OF terminal_id ON terminal_live_sessions
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_identity_immutable');
END;

CREATE TRIGGER terminal_live_sessions_kind_marker_immutable
BEFORE DELETE ON terminal_live_sessions
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_kind_marker_immutable');
END;

CREATE TRIGGER orchestration_runs_reject_live_terminal_insert
BEFORE INSERT ON orchestration_runs
WHEN EXISTS (
  SELECT 1 FROM terminal_live_generations
  WHERE terminal_id = NEW.terminal_id
)
BEGIN
  SELECT RAISE(ABORT, 'orchestration_live_terminal_ineligible');
END;

CREATE TRIGGER orchestration_runs_reject_live_terminal_update
BEFORE UPDATE OF terminal_id ON orchestration_runs
WHEN EXISTS (
  SELECT 1 FROM terminal_live_generations
  WHERE terminal_id = NEW.terminal_id
)
BEGIN
  SELECT RAISE(ABORT, 'orchestration_live_terminal_ineligible');
END;
`;
