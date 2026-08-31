import type { BuiltSessionOwnerKind } from "./built-session-execution-policy.js";

/**
 * Declarative inputs for the one closed, interruptible official fake. This
 * module intentionally has no runtime exports: provider construction and all
 * mutable fake state stay inside openBuiltSessionTestHarness.
 */
export type FakeProviderOutcome =
  | "defect"
  | "empty"
  | "eof"
  | "invalid"
  | "late"
  | "lost"
  | "never"
  | "ok"
  | "populated";

export type FakeProviderGateName =
  "empty" | "exit" | "open" | "prepare" | "start" | "startAck" | "terminate";

export type FakeProviderScript = {
  readonly census?: FakeProviderOutcome;
  readonly censusDefectOnCall?: number;
  readonly censusNeverOnCall?: number;
  readonly defectAfterPrepared?: boolean;
  readonly descendantAfterStart?: boolean;
  readonly emptyProof?: FakeProviderOutcome;
  readonly exitCode?: number;
  readonly handleOwnerKind?: BuiltSessionOwnerKind;
  readonly heldGates?: readonly FakeProviderGateName[];
  readonly helperEofAt?:
    "after_prepared" | "before_prepared" | "during_cleanup";
  readonly identityMismatch?: boolean;
  readonly open?: FakeProviderOutcome;
  readonly openDefectOnCall?: number;
  readonly populatedEmpty?: boolean;
  readonly populatedSessionEmpty?: boolean;
  readonly postDeadline?: boolean;
  readonly prepare?: FakeProviderOutcome;
  readonly reclaim?: FakeProviderOutcome;
  readonly sessionEmptyProof?: FakeProviderOutcome;
  readonly start?: FakeProviderOutcome;
  readonly stderrError?: boolean;
  readonly stdinError?: boolean;
  readonly stdout?: string;
  readonly stdoutError?: boolean;
  readonly terminate?: FakeProviderOutcome;
};
