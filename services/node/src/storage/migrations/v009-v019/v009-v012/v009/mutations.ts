import {
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_MUTATION_SEQUENCE,
  MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
} from "@maiaos/protocol";

/** The live mutation table. */
export const mutationsSql = `
CREATE TABLE terminal_live_mutations (
  command_id TEXT PRIMARY KEY NOT NULL,
  terminal_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  planned_target_generation INTEGER CHECK (
    planned_target_generation IS NULL OR planned_target_generation BETWEEN 2 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  restart_source_cleanup_required INTEGER CHECK (
    restart_source_cleanup_required IS NULL OR
      restart_source_cleanup_required IN (0, 1)
  ),
  mutation_sequence INTEGER NOT NULL CHECK (
    mutation_sequence BETWEEN 1 AND ${String(MAX_TERMINAL_MUTATION_SEQUENCE)}
  ),
  native_operation_sequence INTEGER CHECK (
    native_operation_sequence IS NULL OR native_operation_sequence BETWEEN 1 AND ${String(MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE)}
  ),
  method TEXT NOT NULL CHECK (method IN (
    'terminal.create', 'terminal.controller.request',
    'terminal.controller.acquire', 'terminal.controller.renew',
    'terminal.controller.release', 'terminal.input.write',
    'terminal.session.resize', 'terminal.session.signal',
    'terminal.session.close', 'terminal.session.restart',
    'terminal.session.delete'
  )),
  request_digest TEXT NOT NULL CHECK (
    length(request_digest) = 64 AND request_digest NOT GLOB '*[^a-f0-9]*'
  ),
  controller_epoch INTEGER CHECK (controller_epoch IS NULL OR controller_epoch >= 1),
  controller_revision INTEGER CHECK (controller_revision IS NULL OR controller_revision >= 1),
  input_id TEXT,
  input_sequence INTEGER CHECK (
    input_sequence IS NULL OR input_sequence BETWEEN 1 AND 2147483647
  ),
  input_byte_length INTEGER CHECK (
    input_byte_length IS NULL OR input_byte_length BETWEEN 1 AND 32768
  ),
  input_digest TEXT CHECK (
    input_digest IS NULL OR (
      length(input_digest) = 64 AND input_digest NOT GLOB '*[^a-f0-9]*'
    )
  ),
  resize_columns INTEGER CHECK (
    resize_columns IS NULL OR resize_columns BETWEEN 2 AND 500
  ),
  resize_rows INTEGER CHECK (
    resize_rows IS NULL OR resize_rows BETWEEN 2 AND 300
  ),
  signal_name TEXT CHECK (
    signal_name IS NULL OR signal_name IN ('hangup', 'interrupt', 'terminate')
  ),
  effect_phase TEXT NOT NULL CHECK (
    effect_phase IN ('policy', 'native-effect', 'source-cleanup', 'target-start')
  ),
  dispatch_state TEXT NOT NULL CHECK (
    dispatch_state IN (
      'prepared', 'dispatching', 'attempted', 'acknowledged', 'outcome_unknown'
    )
  ),
  target_attempt TEXT CHECK (
    target_attempt IS NULL OR target_attempt IN (
      'not-attempted', 'may-have-been-attempted', 'attempted'
    )
  ),
  source_cleanup_ack_digest TEXT CHECK (
    source_cleanup_ack_digest IS NULL OR (
      length(source_cleanup_ack_digest) = 64
        AND source_cleanup_ack_digest NOT GLOB '*[^a-f0-9]*'
    )
  ),
  acknowledgement_command_id TEXT
    REFERENCES command_receipts(command_id) ON DELETE RESTRICT,
  acknowledgement_kind TEXT CHECK (
    acknowledgement_kind IS NULL OR acknowledgement_kind IN (
      'policy-recorded', 'process-started', 'pty-write-accepted',
      'pty-resized', 'signal-delivered', 'cleanup-known'
    )
  ),
  acknowledgement_digest TEXT CHECK (
    acknowledgement_digest IS NULL OR (
      length(acknowledgement_digest) = 64
        AND acknowledgement_digest NOT GLOB '*[^a-f0-9]*'
    )
  ),
  acknowledged_byte_length INTEGER CHECK (
    acknowledged_byte_length IS NULL OR
      acknowledged_byte_length BETWEEN 1 AND 32768
  ),
  unknown_reason TEXT CHECK (
    unknown_reason IS NULL OR unknown_reason IN (
      'deadline_exceeded', 'host_failed', 'interrupted',
      'native_acknowledgement_lost', 'node_restarted', 'transport_failed'
    )
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (terminal_id, generation, mutation_sequence),
  UNIQUE (terminal_id, generation, native_operation_sequence),
  UNIQUE (terminal_id, generation, input_id, input_sequence),
  CHECK (
    (method IN (
      'terminal.create', 'terminal.input.write', 'terminal.session.resize',
      'terminal.session.signal', 'terminal.session.close'
    ) AND native_operation_sequence IS NOT NULL) OR
    (method NOT IN (
      'terminal.create', 'terminal.input.write', 'terminal.session.resize',
      'terminal.session.signal', 'terminal.session.close'
    ) AND native_operation_sequence IS NULL)
  ),
  CHECK (
    (method = 'terminal.session.resize' AND resize_columns IS NOT NULL
      AND resize_rows IS NOT NULL) OR
    (method <> 'terminal.session.resize' AND resize_columns IS NULL
      AND resize_rows IS NULL)
  ),
  CHECK (
    (method = 'terminal.session.signal' AND signal_name IS NOT NULL) OR
    (method <> 'terminal.session.signal' AND signal_name IS NULL)
  ),
  CHECK (
    (method = 'terminal.session.restart'
      AND generation < ${String(MAX_TERMINAL_GENERATION)}
      AND planned_target_generation = generation + 1
      AND restart_source_cleanup_required IS NOT NULL
      AND effect_phase IN ('source-cleanup', 'target-start')
      AND target_attempt IS NOT NULL
      AND (
        (effect_phase = 'source-cleanup'
          AND restart_source_cleanup_required = 1
          AND target_attempt = 'not-attempted'
          AND (
            source_cleanup_ack_digest IS NULL OR
            (dispatch_state = 'attempted'
              AND source_cleanup_ack_digest IS NOT NULL)
          )) OR
        (effect_phase = 'target-start'
          AND (
            (restart_source_cleanup_required = 0
              AND source_cleanup_ack_digest IS NULL) OR
            (restart_source_cleanup_required = 1
              AND source_cleanup_ack_digest IS NOT NULL)
          ))
      )) OR
    (method <> 'terminal.session.restart'
      AND planned_target_generation IS NULL
      AND restart_source_cleanup_required IS NULL
      AND target_attempt IS NULL
      AND source_cleanup_ack_digest IS NULL
      AND (
        (method IN (
          'terminal.controller.request', 'terminal.controller.acquire',
          'terminal.controller.renew', 'terminal.controller.release',
          'terminal.session.delete'
        ) AND effect_phase = 'policy') OR
        (method IN (
          'terminal.create', 'terminal.input.write', 'terminal.session.resize',
          'terminal.session.signal', 'terminal.session.close'
        ) AND effect_phase = 'native-effect')
      ))
  ),
  CHECK (
    (method = 'terminal.input.write' AND input_id IS NOT NULL AND
      input_sequence IS NOT NULL AND input_byte_length IS NOT NULL AND
      input_digest IS NOT NULL) OR
    (method <> 'terminal.input.write' AND input_id IS NULL AND
      input_sequence IS NULL AND input_byte_length IS NULL AND
      input_digest IS NULL)
  ),
  CHECK (
    (method IN (
      'terminal.controller.renew', 'terminal.controller.release',
      'terminal.input.write', 'terminal.session.resize',
      'terminal.session.signal', 'terminal.session.close',
      'terminal.session.restart'
    ) AND controller_epoch IS NOT NULL AND controller_revision IS NOT NULL) OR
    (method NOT IN (
      'terminal.controller.renew', 'terminal.controller.release',
      'terminal.input.write', 'terminal.session.resize',
      'terminal.session.signal', 'terminal.session.close',
      'terminal.session.restart'
    ) AND controller_epoch IS NULL AND controller_revision IS NULL)
  ),
  CHECK (
    (method IN (
      'terminal.controller.request', 'terminal.controller.acquire',
      'terminal.controller.renew', 'terminal.controller.release',
      'terminal.session.delete'
    ) AND dispatch_state = 'acknowledged') OR
    (method IN (
      'terminal.create', 'terminal.input.write', 'terminal.session.resize',
      'terminal.session.signal', 'terminal.session.close',
      'terminal.session.restart'
    ) AND dispatch_state IN (
      'prepared', 'dispatching', 'attempted', 'acknowledged', 'outcome_unknown'
    ))
  ),
  CHECK (
    (dispatch_state = 'acknowledged'
      AND acknowledgement_command_id = command_id
      AND acknowledgement_kind IS NOT NULL
      AND acknowledgement_digest IS NOT NULL
      AND unknown_reason IS NULL
      AND (
        (method IN (
          'terminal.controller.request', 'terminal.controller.acquire',
          'terminal.controller.renew', 'terminal.controller.release',
          'terminal.session.delete'
        ) AND acknowledgement_kind = 'policy-recorded'
          AND acknowledged_byte_length IS NULL) OR
        (method IN ('terminal.create', 'terminal.session.restart')
          AND acknowledgement_kind = 'process-started'
          AND acknowledged_byte_length IS NULL) OR
        (method = 'terminal.input.write'
          AND acknowledgement_kind = 'pty-write-accepted'
          AND acknowledged_byte_length = input_byte_length) OR
        (method = 'terminal.session.resize'
          AND acknowledgement_kind = 'pty-resized'
          AND acknowledged_byte_length IS NULL) OR
        (method = 'terminal.session.signal'
          AND acknowledgement_kind = 'signal-delivered'
          AND acknowledged_byte_length IS NULL) OR
        (method = 'terminal.session.close'
          AND acknowledgement_kind = 'cleanup-known'
          AND acknowledged_byte_length IS NULL)
      )) OR
    (dispatch_state = 'outcome_unknown'
      AND method IN (
        'terminal.create', 'terminal.input.write', 'terminal.session.resize',
        'terminal.session.signal', 'terminal.session.close',
        'terminal.session.restart'
      ) AND acknowledgement_command_id IS NULL
      AND acknowledgement_kind IS NULL AND acknowledgement_digest IS NULL
      AND acknowledged_byte_length IS NULL AND unknown_reason IS NOT NULL) OR
    (dispatch_state IN ('prepared', 'dispatching', 'attempted')
      AND method IN (
        'terminal.create', 'terminal.input.write', 'terminal.session.resize',
        'terminal.session.signal', 'terminal.session.close',
        'terminal.session.restart'
      ) AND acknowledgement_command_id IS NULL
      AND acknowledgement_kind IS NULL AND acknowledgement_digest IS NULL
      AND acknowledged_byte_length IS NULL AND unknown_reason IS NULL)
  ),
  CHECK (
    method <> 'terminal.session.restart' OR
    (effect_phase = 'source-cleanup'
      AND dispatch_state IN (
        'prepared', 'dispatching', 'attempted', 'outcome_unknown'
      ) AND target_attempt = 'not-attempted') OR
    (effect_phase = 'target-start' AND (
      (dispatch_state = 'prepared' AND target_attempt = 'not-attempted') OR
      (dispatch_state = 'dispatching'
        AND target_attempt = 'may-have-been-attempted') OR
      (dispatch_state = 'attempted' AND target_attempt = 'attempted') OR
      (dispatch_state = 'acknowledged' AND target_attempt = 'attempted') OR
      (dispatch_state = 'outcome_unknown'
        AND target_attempt IN ('may-have-been-attempted', 'attempted')
        AND unknown_reason = 'native_acknowledgement_lost')
    ))
  ),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT
) STRICT;
`;
