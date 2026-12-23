const MAX_TERMINAL_MUTATIONS_PER_TERMINAL = 65_536;

/** The live mutation triggers. */
export const mutationTriggersSql = `
CREATE TRIGGER terminal_live_mutations_bound_insert
BEFORE INSERT ON terminal_live_mutations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id
      AND generation = NEW.generation
      AND mutation_head + 1 = NEW.mutation_sequence
      AND (
        NEW.native_operation_sequence IS NULL OR
        native_operation_head + 1 = NEW.native_operation_sequence
      )
      AND deleted_at IS NULL
      AND (
        (NEW.method = 'terminal.create' AND state = 'creating'
          AND generation = 1 AND NEW.mutation_sequence = 1
          AND NEW.native_operation_sequence = 1
          AND NEW.effect_phase = 'native-effect'
          AND NEW.dispatch_state = 'prepared') OR
        (NEW.method IN (
          'terminal.controller.request', 'terminal.controller.acquire',
          'terminal.controller.renew', 'terminal.controller.release'
        ) AND state = 'running' AND NEW.effect_phase = 'policy'
          AND NEW.dispatch_state = 'acknowledged') OR
        (NEW.method IN (
          'terminal.input.write', 'terminal.session.resize',
          'terminal.session.signal'
        ) AND state = 'running' AND NEW.effect_phase = 'native-effect'
          AND NEW.dispatch_state = 'prepared') OR
        (NEW.method = 'terminal.session.close' AND state = 'running'
          AND NEW.effect_phase = 'native-effect'
          AND NEW.dispatch_state = 'prepared') OR
        (NEW.method = 'terminal.session.restart'
          AND (
            (state = 'running' AND cleanup_state = 'pending'
              AND NEW.effect_phase = 'source-cleanup'
              AND NEW.restart_source_cleanup_required = 1) OR
            (state = 'exited'
              AND cleanup_state = 'known_identity_members_complete'
              AND NEW.effect_phase = 'target-start'
              AND NEW.restart_source_cleanup_required = 0)
          ) AND NEW.dispatch_state = 'prepared') OR
        (NEW.method = 'terminal.session.delete'
          AND state IN ('exited', 'disconnected')
          AND NEW.effect_phase = 'policy'
          AND NEW.dispatch_state = 'acknowledged')
      )
  ) THEN RAISE(ABORT, 'terminal_live_mutation_sequence_invalid') END;
  SELECT CASE WHEN NEW.dispatch_state <> 'acknowledged'
    AND NEW.dispatch_state <> 'prepared'
  THEN RAISE(ABORT, 'terminal_live_mutation_initial_state_invalid') END;
  SELECT CASE WHEN NEW.dispatch_state = 'prepared' AND EXISTS (
    SELECT 1 FROM terminal_live_mutations
    WHERE terminal_id = NEW.terminal_id
      AND dispatch_state IN ('prepared', 'dispatching', 'attempted')
  ) THEN RAISE(ABORT, 'terminal_live_native_operation_in_flight') END;
  SELECT CASE WHEN NEW.effect_phase = 'policy' AND EXISTS (
    SELECT 1 FROM terminal_live_mutations
    WHERE terminal_id = NEW.terminal_id
      AND dispatch_state IN ('prepared', 'dispatching', 'attempted')
  ) THEN RAISE(ABORT, 'terminal_live_native_operation_in_flight') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_mutations
    WHERE terminal_id = NEW.terminal_id
  ) >= ${String(MAX_TERMINAL_MUTATIONS_PER_TERMINAL)}
  THEN RAISE(ABORT, 'terminal_live_mutation_history_limit') END;
END;

CREATE TRIGGER terminal_live_mutations_final_receipt_insert
BEFORE INSERT ON terminal_live_mutations
WHEN NEW.dispatch_state IN ('acknowledged', 'outcome_unknown')
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM command_receipts receipt
    WHERE receipt.command_id = NEW.command_id
      AND receipt.actor_id = 'actor_local_user'
      AND receipt.method = NEW.method
      AND receipt.target_type = 'terminal'
      AND receipt.target_id = NEW.terminal_id
      AND length(CAST(receipt.result_json AS BLOB)) <= 65536
      AND instr(receipt.result_json, 'bytesBase64') = 0
      AND instr(receipt.result_json, 'rawInput') = 0
  ) THEN RAISE(ABORT, 'terminal_live_acknowledgement_receipt_invalid') END;
END;

CREATE TRIGGER terminal_live_mutations_advance_head
AFTER INSERT ON terminal_live_mutations
BEGIN
  UPDATE terminal_live_sessions
  SET mutation_head = NEW.mutation_sequence,
    native_operation_head = COALESCE(
      NEW.native_operation_sequence, native_operation_head
    )
  WHERE terminal_id = NEW.terminal_id;
END;

CREATE TRIGGER terminal_live_mutations_finality
BEFORE UPDATE
ON terminal_live_mutations
BEGIN
  SELECT CASE WHEN NOT (
    (OLD.method <> 'terminal.session.restart' AND (
      (OLD.dispatch_state = 'prepared' AND NEW.dispatch_state = 'dispatching') OR
      (OLD.dispatch_state = 'dispatching' AND NEW.dispatch_state = 'attempted') OR
      (OLD.dispatch_state IN ('dispatching', 'attempted')
        AND NEW.dispatch_state = 'outcome_unknown') OR
      (OLD.dispatch_state = 'attempted'
        AND NEW.dispatch_state = 'acknowledged')
    )) OR
    (OLD.method = 'terminal.session.restart'
      AND OLD.effect_phase = NEW.effect_phase AND (
        (OLD.dispatch_state = 'prepared'
          AND NEW.dispatch_state = 'dispatching') OR
        (OLD.dispatch_state = 'dispatching'
          AND NEW.dispatch_state = 'attempted') OR
        (OLD.dispatch_state IN ('dispatching', 'attempted')
          AND NEW.dispatch_state = 'outcome_unknown') OR
        (OLD.effect_phase = 'target-start'
          AND OLD.dispatch_state = 'attempted'
          AND NEW.dispatch_state = 'acknowledged') OR
        (OLD.effect_phase = 'source-cleanup'
          AND OLD.dispatch_state = 'attempted'
          AND NEW.dispatch_state = 'attempted'
          AND OLD.source_cleanup_ack_digest IS NULL
          AND NEW.source_cleanup_ack_digest IS NOT NULL)
      )) OR
    (OLD.method = 'terminal.session.restart'
      AND OLD.effect_phase = 'source-cleanup'
      AND OLD.dispatch_state = 'attempted'
      AND NEW.effect_phase = 'target-start'
      AND NEW.dispatch_state = 'prepared'
      AND OLD.source_cleanup_ack_digest IS NOT NULL
      AND NEW.source_cleanup_ack_digest = OLD.source_cleanup_ack_digest)
  ) THEN RAISE(ABORT, 'terminal_live_mutation_transition_invalid') END;
  SELECT CASE WHEN OLD.method = 'terminal.session.restart'
    AND OLD.effect_phase = 'source-cleanup'
    AND NEW.effect_phase = 'target-start'
    AND NOT EXISTS (
      SELECT 1 FROM terminal_live_sessions
      WHERE terminal_id = OLD.terminal_id AND generation = OLD.generation
        AND state = 'restarting'
        AND cleanup_state = 'known_identity_members_complete'
        AND deleted_at IS NULL
    )
  THEN RAISE(ABORT, 'terminal_live_restart_source_cleanup_incomplete') END;
  SELECT CASE WHEN NEW.dispatch_state IN ('acknowledged', 'outcome_unknown')
    AND NOT EXISTS (
    SELECT 1 FROM command_receipts receipt
    WHERE receipt.command_id = NEW.command_id
      AND receipt.actor_id = 'actor_local_user'
      AND receipt.method = NEW.method
      AND receipt.target_type = 'terminal'
      AND receipt.target_id = NEW.terminal_id
      AND length(CAST(receipt.result_json AS BLOB)) <= 65536
      AND instr(receipt.result_json, 'bytesBase64') = 0
      AND instr(receipt.result_json, 'rawInput') = 0
  ) THEN RAISE(ABORT, 'terminal_live_acknowledgement_receipt_invalid') END;
END;

CREATE TRIGGER terminal_live_mutations_identity_immutable
BEFORE UPDATE OF command_id, terminal_id, generation, mutation_sequence,
  native_operation_sequence,
  planned_target_generation, restart_source_cleanup_required,
  method, request_digest, controller_epoch, controller_revision,
  input_id, input_sequence, input_byte_length, input_digest,
  resize_columns, resize_rows, signal_name, created_at
ON terminal_live_mutations
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_mutation_identity_immutable');
END;

CREATE TRIGGER terminal_live_mutations_retained
BEFORE DELETE ON terminal_live_mutations
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_mutation_retained');
END;
`;
