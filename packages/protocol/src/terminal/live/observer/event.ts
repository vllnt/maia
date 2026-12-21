import type {
  LiveTerminalCleanup,
  LiveTerminalExecutionCapability,
  LiveTerminalExit,
  LiveTerminalOutputChunk,
  LiveTerminalSession,
  LiveTerminalState,
} from "../session/index.js";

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
