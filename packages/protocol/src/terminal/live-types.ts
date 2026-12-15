export type LiveTerminalViewport = {
  readonly columns: number;
  readonly rows: number;
};

export type LiveTerminalExecutionCapability = {
  readonly assumption: "cooperative_unsandboxed_local_user_code_may_include_automation";
  readonly hardContainment: false;
  readonly limits: {
    readonly cpuTime: "unavailable";
    readonly memory: "unavailable";
    readonly processCount: "unavailable";
    readonly survivorCleanup: "unavailable";
    readonly wallTime: "cooperative";
  };
  readonly measurementSources: {
    readonly host: "process_host";
    readonly knownMembers: "darwin_descendant_snapshot" | "linux_cgroup";
  };
  readonly releaseQualified: false;
  readonly revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1";
  readonly sourceCandidate: true;
  readonly tier: "local_user_interactive_terminal";
};

/**
 * Why the process host failed a Terminal, when it said: the step that failed
 * (`launch` before the shell ran, `run` after) and the host's words, capped
 * and with secrets redacted.
 */
export type LiveTerminalFailure = {
  readonly message: string;
  readonly step: "cleanup" | "launch" | "prepare" | "protocol" | "run";
};

export type LiveTerminalCleanup =
  | {
      readonly failure?: LiveTerminalFailure;
      readonly reason:
        | "cleanup_deadline"
        | "containment_lost"
        | "host_failed"
        | "identity_observation_lost"
        | "native_acknowledgement_lost"
        | "node_restarted";
      readonly semantic: "known_identity_members";
      readonly state: "unknown";
    }
  | {
      readonly semantic: "known_identity_members";
      readonly state: "pending";
    }
  | {
      readonly semantic: "known_identity_members_complete";
      readonly state: "known_identity_members_complete";
      readonly unknownSurvivorExclusion: "unavailable";
    };

export type LiveTerminalExit = {
  readonly code?: number;
  readonly observedAt: string;
  readonly signal?: "hangup" | "interrupt" | "kill" | "terminate" | "unknown";
};

export type LiveTerminalState =
  "closing" | "creating" | "disconnected" | "exited" | "restarting" | "running";

type LiveTerminalSessionBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly chunkHead: string;
  readonly createdAt: string;
  readonly eventHead: string;
  readonly generation: number;
  readonly id: string;
  readonly mutationHead: string;
  readonly projectId: string;
  readonly revision: string;
  readonly schemaVersion: "maia.terminal-session/v1alpha1";
  readonly updatedAt: string;
  readonly viewport: LiveTerminalViewport;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

export type LiveTerminalSession = LiveTerminalSessionBase &
  (
    | {
        readonly cleanup: Extract<
          LiveTerminalCleanup,
          { state: "known_identity_members_complete" | "pending" }
        >;
        readonly state: "restarting";
      }
    | {
        readonly cleanup: Extract<LiveTerminalCleanup, { state: "pending" }>;
        readonly state: "closing";
      }
    | {
        readonly cleanup: Extract<LiveTerminalCleanup, { state: "pending" }>;
        readonly state: "creating" | "running";
      }
    | {
        readonly cleanup: Extract<LiveTerminalCleanup, { state: "unknown" }>;
        readonly exit?: LiveTerminalExit;
        readonly state: "disconnected";
      }
    | {
        readonly cleanup: LiveTerminalCleanup;
        readonly exit: LiveTerminalExit;
        readonly state: "exited";
      }
  );

export type LiveTerminalOutputChunk = {
  readonly bytesBase64: string;
  readonly capability: LiveTerminalExecutionCapability;
  readonly cursor: string;
  readonly generation: number;
  readonly recordedAt: string;
  readonly schemaVersion: "maia.terminal-observer-event/v1alpha1";
  readonly terminalId: string;
};

type LiveTerminalObserverEventBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly cursor: string;
  readonly recordedAt: string;
  readonly schemaVersion: "maia.terminal-observer-event/v1alpha1";
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalObserverEvent = LiveTerminalObserverEventBase &
  (
    | { readonly bytesBase64: string; readonly type: "output" }
    | { readonly cleanup: LiveTerminalCleanup; readonly type: "cleanup" }
    | { readonly exit: LiveTerminalExit; readonly type: "exit" }
    | {
        readonly headCursor: string;
        readonly oldestAvailableCursor: string;
        readonly reason: "backpressure" | "cursor_expired";
        readonly recovery: "resync-required";
        readonly requestedAfterCursor?: string;
        readonly type: "gap";
      }
    | {
        readonly leaseId: string;
        readonly reason: "expired" | "policy" | "released" | "superseded";
        readonly type: "controller-revoked";
      }
    | {
        readonly previousCleanup: LiveTerminalCleanup;
        readonly previousGeneration: number;
        readonly previousRevision: string;
        readonly previousState: LiveTerminalState;
        readonly terminal: LiveTerminalSession;
        readonly transition:
          | "create-failure-cleanup"
          | "generation-outcome-unknown"
          | "generation-started"
          | "state-changed";
        readonly type: "lifecycle-transition";
      }
  );

export type LiveTerminalObserverSnapshot = {
  readonly headCursor: string;
  readonly oldestAvailableCursor: string;
  readonly retainedBytes: number;
  readonly retainedLines: number;
  readonly tail: readonly LiveTerminalOutputChunk[];
  readonly terminal: LiveTerminalSession;
};

type LiveTerminalControllerRequestBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly expiresAt: string;
  readonly id: string;
  readonly requestedAt: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerRequest = LiveTerminalControllerRequestBase &
  (
    | { readonly position: number; readonly state: "pending" }
    | {
        readonly reason: "expired" | "policy" | "queue_saturated";
        readonly state: "denied";
      }
    | { readonly state: "ready" }
  );

type LiveTerminalControllerLeaseBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly epoch: string;
  readonly expiresAt: string;
  readonly id: string;
  readonly revision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerLease = LiveTerminalControllerLeaseBase &
  (
    | { readonly state: "active" }
    | { readonly state: "expired" | "released" | "revoked" }
  );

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

type OutcomeUnknownFor<
  TMethod extends LiveTerminalMutationOutcomeUnknown["method"],
> = Extract<LiveTerminalMutationOutcomeUnknown, { readonly method: TMethod }>;

type Acknowledged<TFields> = TFields & {
  readonly outcome: "acknowledged";
  readonly receipt: LiveTerminalMutationReceipt;
};

/** A listed program that runs instead of the shell, with argv items. */
export type LiveTerminalProgram = {
  readonly argv: readonly string[];
  readonly name: string;
};

export type LiveTerminalCreateParameters = LiveTerminalViewport & {
  readonly commandId: string;
  readonly expectedRevision: "0";
  readonly mode: "interactive";
  readonly program?: LiveTerminalProgram;
  readonly workspaceId: string;
};

export type LiveTerminalCreateResult =
  | Acknowledged<{
      readonly accepted: true;
      readonly delivery: "duplicate" | "new";
      readonly method: "terminal.create";
      readonly terminal: LiveTerminalSession;
    }>
  | OutcomeUnknownFor<"terminal.create">;

export type LiveTerminalObserverAttachParameters = {
  readonly afterCursor?: string;
  readonly attachId: string;
  readonly commandId: string;
  readonly requestedLeaseDurationMs: number;
  readonly terminalId: string;
};

export type LiveTerminalObserverAttachResult = {
  readonly attachId: string;
  readonly capability: LiveTerminalExecutionCapability;
  readonly delivery: "duplicate" | "new";
  readonly expiresAt: string;
  readonly method: "terminal.observer.attach";
  readonly observerId: string;
  readonly renewal: "successful-check-renews";
  readonly snapshot: LiveTerminalObserverSnapshot;
  readonly terminalGeneration: number;
};

export type LiveTerminalObserverCheckParameters = {
  readonly afterCursor: string;
  readonly limit: number;
  readonly observerId: string;
  readonly terminalId: string;
  readonly waitMilliseconds: number;
};

export type LiveTerminalObserverCheckResult = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly events: readonly LiveTerminalObserverEvent[];
  readonly headCursor: string;
  readonly leaseExpiresAt: string;
  readonly method: "terminal.observer.check";
  readonly observerId: string;
  readonly renewal: "successful-check-renewed";
  readonly terminalGeneration: number;
  readonly terminalId: string;
  readonly timedOut: boolean;
};

export type LiveTerminalObserverDetachParameters = {
  readonly observerId: string;
  readonly terminalId: string;
};

export type LiveTerminalObserverDetachResult = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly detached: true;
  readonly method: "terminal.observer.detach";
  readonly observerId: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalObserverResyncParameters = {
  readonly terminalId: string;
};

export type LiveTerminalObserverResyncResult = {
  readonly method: "terminal.observer.resync";
  readonly snapshot: LiveTerminalObserverSnapshot;
};

export type LiveTerminalControllerRequestParameters = {
  readonly commandId: string;
  readonly requestedLeaseDurationMs: number;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerRequestResult =
  | Acknowledged<{
      readonly controllerRequest: LiveTerminalControllerRequest;
      readonly method: "terminal.controller.request";
    }>
  | OutcomeUnknownFor<"terminal.controller.request">;

export type LiveTerminalControllerRequestShowParameters = {
  readonly controllerRequestId: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalControllerRequestShowResult = {
  readonly controllerRequest: LiveTerminalControllerRequest;
  readonly method: "terminal.controller.request.show";
};

type LiveTerminalControllerFence = {
  readonly commandId: string;
  readonly controller: {
    readonly epoch: string;
    readonly expiresAt: string;
    readonly id: string;
    readonly revision: string;
    readonly terminalGeneration: number;
    readonly terminalId: string;
  };
  readonly expectedTerminalRevision: string;
  readonly terminalId: string;
};

export type LiveTerminalControllerAcquireParameters = {
  readonly commandId: string;
  readonly controllerRequestId: string;
  readonly expectedTerminalRevision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

type ControllerLeaseResult<
  TMethod extends
    | "terminal.controller.acquire"
    | "terminal.controller.release"
    | "terminal.controller.renew",
> =
  | Acknowledged<{
      readonly lease: LiveTerminalControllerLease;
      readonly method: TMethod;
    }>
  | OutcomeUnknownFor<TMethod>;

export type LiveTerminalControllerAcquireResult =
  ControllerLeaseResult<"terminal.controller.acquire">;

export type LiveTerminalControllerRenewParameters =
  LiveTerminalControllerFence & {
    readonly requestedLeaseDurationMs: number;
  };
export type LiveTerminalControllerRenewResult =
  ControllerLeaseResult<"terminal.controller.renew">;

export type LiveTerminalControllerReleaseParameters =
  LiveTerminalControllerFence;
export type LiveTerminalControllerReleaseResult =
  ControllerLeaseResult<"terminal.controller.release">;

export type LiveTerminalWriteParameters = LiveTerminalControllerFence & {
  readonly bytesBase64: string;
  readonly inputId: string;
  readonly inputSequence: number;
};

export type LiveTerminalWriteResult =
  | Acknowledged<{
      readonly acceptedBytes: number;
      readonly inputId: string;
      readonly inputSequence: number;
      readonly method: "terminal.input.write";
      readonly terminal: LiveTerminalSession;
    }>
  | OutcomeUnknownFor<"terminal.input.write">;

export type LiveTerminalResizeParameters = LiveTerminalControllerFence &
  LiveTerminalViewport;
export type LiveTerminalSignalParameters = LiveTerminalControllerFence & {
  readonly signal: "hangup" | "interrupt" | "terminate";
};
export type LiveTerminalCloseParameters = LiveTerminalControllerFence;
export type LiveTerminalRestartParameters = LiveTerminalControllerFence;

type TerminalSessionMutationResult<
  TMethod extends
    | "terminal.session.close"
    | "terminal.session.resize"
    | "terminal.session.signal",
> =
  | Acknowledged<{
      readonly method: TMethod;
      readonly terminal: LiveTerminalSession;
    }>
  | OutcomeUnknownFor<TMethod>;

export type LiveTerminalResizeResult =
  TerminalSessionMutationResult<"terminal.session.resize">;
export type LiveTerminalSignalResult =
  TerminalSessionMutationResult<"terminal.session.signal">;
export type LiveTerminalCloseResult =
  TerminalSessionMutationResult<"terminal.session.close">;
export type LiveTerminalRestartResult =
  | Acknowledged<{
      readonly method: "terminal.session.restart";
      readonly terminal: LiveTerminalSession;
    }>
  | LiveTerminalRestartOutcomeUnknown;

export type LiveTerminalDeleteParameters = {
  readonly commandId: string;
  readonly expectedTerminalRevision: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

export type LiveTerminalDeleteResult =
  | Acknowledged<{
      readonly capability: LiveTerminalExecutionCapability;
      readonly deletedAt: string;
      readonly method: "terminal.session.delete";
      readonly terminalGeneration: number;
      readonly terminalId: string;
    }>
  | OutcomeUnknownFor<"terminal.session.delete">;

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

export type LiveTerminalResult =
  | LiveTerminalCloseResult
  | LiveTerminalControllerAcquireResult
  | LiveTerminalControllerReleaseResult
  | LiveTerminalControllerRenewResult
  | LiveTerminalControllerRequestResult
  | LiveTerminalControllerRequestShowResult
  | LiveTerminalCreateResult
  | LiveTerminalDeleteResult
  | LiveTerminalObserverAttachResult
  | LiveTerminalObserverCheckResult
  | LiveTerminalObserverDetachResult
  | LiveTerminalObserverResyncResult
  | LiveTerminalReconcileResult
  | LiveTerminalResizeResult
  | LiveTerminalRestartResult
  | LiveTerminalSignalResult
  | LiveTerminalWriteResult;
