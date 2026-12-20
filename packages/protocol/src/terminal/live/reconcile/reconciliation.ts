import type {
  LiveTerminalMutationReceipt,
  LiveTerminalOperation,
} from "../mutation/index.js";
import type { LiveTerminalSession } from "../session/index.js";

type LiveTerminalOrdinaryReconcileParameters = {
  readonly commandId: string;
  readonly mutationSequence: number;
  readonly operation: Exclude<LiveTerminalOperation, "restart">;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

type LiveTerminalRestartReconcileParameters = {
  readonly commandId: string;
  readonly mutationSequence: number;
  readonly operation: "restart";
  readonly plannedTargetTerminalGeneration: number;
  readonly sourceTerminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalReconcileParameters =
  | LiveTerminalOrdinaryReconcileParameters
  | LiveTerminalRestartReconcileParameters;

type LiveTerminalOrdinaryReconcileResultBase = {
  readonly checkedAt: string;
  readonly commandId: string;
  readonly method: "terminal.mutation.reconcile";
  readonly mutationSequence: number;
  readonly operation: Exclude<LiveTerminalOperation, "restart">;
  readonly originalReplay: "forbidden";
  readonly terminal: LiveTerminalSession;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

type LiveTerminalOrdinaryReconcileResult =
  LiveTerminalOrdinaryReconcileResultBase &
    (
      | {
          readonly next: "new-mutation-only";
          readonly receipt: "not_found";
          readonly state: "not_found";
        }
      | {
          readonly next: "new-mutation-only";
          readonly receipt: LiveTerminalMutationReceipt;
          readonly state: "acknowledged";
        }
      | {
          readonly next: "reconcile-again";
          readonly receipt: "unknown";
          readonly state: "still_unknown";
        }
    );

type LiveTerminalRestartReconcileResultBase = {
  readonly checkedAt: string;
  readonly commandId: string;
  readonly method: "terminal.mutation.reconcile";
  readonly mutationSequence: number;
  readonly operation: "restart";
  readonly originalReplay: "forbidden";
  readonly plannedTargetTerminalGeneration: number;
  readonly sourceTerminalGeneration: number;
  readonly terminal: LiveTerminalSession;
  readonly terminalId: string;
};

type LiveTerminalRestartReconcileResult =
  LiveTerminalRestartReconcileResultBase &
    (
      | {
          readonly effectPhase: "not-found";
          readonly next: "new-mutation-only";
          readonly receipt: "not_found";
          readonly state: "not_found";
          readonly targetAttempt: "unknown";
        }
      | {
          readonly effectPhase: "source-cleanup";
          readonly next: "reconcile-again";
          readonly receipt: "unknown";
          readonly state: "still_unknown";
          readonly targetAttempt: "not-attempted";
        }
      | {
          readonly effectPhase: "target-start";
          readonly next: "new-mutation-only";
          readonly receipt: Extract<
            LiveTerminalMutationReceipt,
            { readonly method: "terminal.session.restart" }
          >;
          readonly state: "acknowledged";
          readonly targetAttempt: "attempted";
        }
      | {
          readonly effectPhase: "target-start";
          readonly next: "reconcile-again";
          readonly receipt: "unknown";
          readonly state: "still_unknown";
          readonly targetAttempt: "attempted" | "may-have-been-attempted";
        }
    );

export type LiveTerminalReconcileResult =
  LiveTerminalOrdinaryReconcileResult | LiveTerminalRestartReconcileResult;
