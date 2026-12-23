import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

import type {
  LiveTerminalMutationIdentity,
  LiveTerminalMutationRecord,
} from "./rows.js";

export type PrepareLiveTerminalRestartInput = {
  readonly commandId: string;
  readonly controllerEpoch: string;
  readonly controllerRevision: string;
  readonly expectedRevision: string;
  readonly generation: number;
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly terminalId: string;
};

export type RestartPreparation = {
  readonly cleanupState: string;
  readonly mutationHead: string;
  readonly revision: string;
  readonly state: string;
};

export type PreparedRestartInsert = {
  readonly mutationSequence: number;
  readonly restart: PrepareLiveTerminalRestartInput;
  readonly sourceCleanupRequired: boolean;
};

export const preparedRestartSql = `INSERT INTO terminal_live_mutations(
  command_id, terminal_id, generation, planned_target_generation,
  restart_source_cleanup_required, mutation_sequence,
  native_operation_sequence, method,
  request_digest, controller_epoch, controller_revision, effect_phase,
  dispatch_state, target_attempt, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, 'terminal.session.restart', ?, ?, ?, ?,
  'prepared', 'not-attempted', ?, ?)`;

export type RecordLiveTerminalSourceCleanupInput =
  LiveTerminalMutationIdentity & {
    readonly acknowledgementDigest: string;
    readonly recordedAt: string;
  };

export const requireSourceCleanupMutation = (
  current: LiveTerminalMutationRecord,
): number => {
  if (
    current.method !== "terminal.session.restart" ||
    current.effectPhase !== "source-cleanup" ||
    current.dispatchState !== "attempted" ||
    current.plannedTargetGeneration !== current.generation + 1
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The restart source cleanup acknowledgement is stale.",
    );
  }
  return current.plannedTargetGeneration;
};
