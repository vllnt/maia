import type {
  LiveTerminalExecutionCapability,
  LiveTerminalSession,
  LiveTerminalViewport,
} from "../session/index.js";

export type LiveTerminalOperation =
  | "close"
  | "controller.acquire"
  | "controller.release"
  | "controller.renew"
  | "controller.request"
  | "create"
  | "delete"
  | "resize"
  | "restart"
  | "signal"
  | "write";

type LiveTerminalMutationReceiptBase = {
  readonly actorId: "actor_local_user";
  readonly capability: LiveTerminalExecutionCapability;
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly mutationSequence: number;
  readonly receiptId: string;
  readonly recordedAt: string;
  readonly schemaVersion: "maia.terminal-mutation/v1alpha1";
  readonly terminalGeneration: number;
  readonly terminalId: string;
  readonly terminalRevision: string;
};

export type LiveTerminalMutationReceipt = LiveTerminalMutationReceiptBase &
  (
    | {
        readonly method: "terminal.controller.acquire";
        readonly nativeAcknowledgement: { readonly fact: "not_applicable" };
        readonly operation: "controller.acquire";
      }
    | {
        readonly method: "terminal.controller.release";
        readonly nativeAcknowledgement: { readonly fact: "not_applicable" };
        readonly operation: "controller.release";
      }
    | {
        readonly method: "terminal.controller.renew";
        readonly nativeAcknowledgement: { readonly fact: "not_applicable" };
        readonly operation: "controller.renew";
      }
    | {
        readonly method: "terminal.controller.request";
        readonly nativeAcknowledgement: { readonly fact: "not_applicable" };
        readonly operation: "controller.request";
      }
    | {
        readonly method: "terminal.create";
        readonly nativeAcknowledgement: { readonly fact: "generation_started" };
        readonly nativeOperationSequence: number;
        readonly operation: "create";
      }
    | {
        readonly method: "terminal.input.write";
        readonly nativeAcknowledgement: {
          readonly acceptedBytes: number;
          readonly byteLength: number;
          readonly fact: "pty_master_all_bytes_accepted";
          readonly inputId: string;
          readonly inputSequence: number;
          readonly sha256: string;
        };
        readonly nativeOperationSequence: number;
        readonly operation: "write";
      }
    | {
        readonly method: "terminal.session.close";
        readonly nativeAcknowledgement: {
          readonly fact: "known_identity_members_complete";
          readonly unknownSurvivorExclusion: "unavailable";
        };
        readonly nativeOperationSequence: number;
        readonly operation: "close";
      }
    | {
        readonly method: "terminal.session.delete";
        readonly nativeAcknowledgement: { readonly fact: "not_applicable" };
        readonly operation: "delete";
      }
    | {
        readonly method: "terminal.session.resize";
        readonly nativeAcknowledgement: LiveTerminalViewport & {
          readonly fact: "tiocswinsz_succeeded";
        };
        readonly nativeOperationSequence: number;
        readonly operation: "resize";
      }
    | {
        readonly method: "terminal.session.restart";
        readonly nativeAcknowledgement: {
          readonly fact: "generation_started";
          readonly previousCleanup: "known_identity_members_complete";
        };
        readonly operation: "restart";
        readonly sourceTerminalGeneration: number;
      }
    | {
        readonly method: "terminal.session.signal";
        readonly nativeAcknowledgement: {
          readonly fact: "tiocsig_succeeded";
          readonly signal: "hangup" | "interrupt" | "terminate";
        };
        readonly nativeOperationSequence: number;
        readonly operation: "signal";
      }
  );

type LiveTerminalOutcomeUnknownBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly commandId: string;
  readonly mutationSequence: number;
  readonly outcome: "outcome_unknown";
  readonly reconciliation: "terminal.mutation.reconcile-required";
  readonly replay: "forbidden";
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

type LiveTerminalNonWriteUnknown = LiveTerminalOutcomeUnknownBase &
  (
    | {
        readonly method: "terminal.controller.acquire";
        readonly operation: "controller.acquire";
      }
    | {
        readonly method: "terminal.controller.release";
        readonly operation: "controller.release";
      }
    | {
        readonly method: "terminal.controller.renew";
        readonly operation: "controller.renew";
      }
    | {
        readonly method: "terminal.controller.request";
        readonly operation: "controller.request";
      }
    | {
        readonly method: "terminal.session.delete";
        readonly operation: "delete";
      }
  );

type LiveTerminalNativeNonWriteUnknown = LiveTerminalOutcomeUnknownBase & {
  readonly nativeOperationSequence: number;
} & (
    | { readonly method: "terminal.create"; readonly operation: "create" }
    | {
        readonly method: "terminal.session.close";
        readonly operation: "close";
      }
    | {
        readonly method: "terminal.session.resize";
        readonly operation: "resize";
      }
    | {
        readonly method: "terminal.session.signal";
        readonly operation: "signal";
      }
  );

export type LiveTerminalMutationOutcomeUnknown =
  | LiveTerminalNativeNonWriteUnknown
  | LiveTerminalNonWriteUnknown
  | (LiveTerminalOutcomeUnknownBase & {
      readonly byteLength: number;
      readonly inputId: string;
      readonly inputSequence: number;
      readonly method: "terminal.input.write";
      readonly nativeOperationSequence: number;
      readonly operation: "write";
      readonly sha256: string;
    })
  | LiveTerminalRestartOutcomeUnknown;

type LiveTerminalRestartOutcomeUnknownBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly commandId: string;
  readonly method: "terminal.session.restart";
  readonly mutationSequence: number;
  readonly operation: "restart";
  readonly outcome: "outcome_unknown";
  readonly plannedTargetTerminalGeneration: number;
  readonly reconciliation: "terminal.mutation.reconcile-required";
  readonly replay: "forbidden";
  readonly sourceTerminalGeneration: number;
  readonly terminal: LiveTerminalSession;
  readonly terminalId: string;
};

export type LiveTerminalRestartOutcomeUnknown =
  LiveTerminalRestartOutcomeUnknownBase &
    (
      | {
          readonly effectPhase: "source-cleanup";
          readonly targetAttempt: "not-attempted";
        }
      | {
          readonly effectPhase: "target-start";
          readonly targetAttempt: "attempted" | "may-have-been-attempted";
        }
    );

export type OutcomeUnknownFor<
  TMethod extends LiveTerminalMutationOutcomeUnknown["method"],
> = Extract<LiveTerminalMutationOutcomeUnknown, { readonly method: TMethod }>;

export type Acknowledged<TFields> = TFields & {
  readonly outcome: "acknowledged";
  readonly receipt: LiveTerminalMutationReceipt;
};
