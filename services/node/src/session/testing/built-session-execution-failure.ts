export type BuiltSessionFailureReason =
  | "cancelled"
  | "cleanup_unknown"
  | "deadline"
  | "non_numeric"
  | "platform_unsupported"
  | "spawn"
  | "stderr_failed"
  | "stdin_failed"
  | "stdout_failed";

export class BuiltSessionAuthorityFailure extends Error {
  readonly _tag = "BuiltSessionAuthorityFailure";
  readonly cause: unknown;
  cleanupCause: unknown;
  readonly helpersCreated: number;
  readonly reason: BuiltSessionFailureReason;
  readonly stderr: string;
  readonly stdout: string;
  readonly targetsCreated: number;
  constructor(input: {
    readonly cause?: unknown;
    readonly cleanupCause?: unknown;
    readonly helpersCreated?: number;
    readonly message: string;
    readonly reason: BuiltSessionFailureReason;
    readonly stderr?: string;
    readonly stdout?: string;
    readonly targetsCreated?: number;
  }) {
    super(
      input.message,
      input.cause === undefined ? undefined : { cause: input.cause },
    );
    this.cause = input.cause;
    this.cleanupCause = input.cleanupCause;
    this.helpersCreated = input.helpersCreated ?? 0;
    this.reason = input.reason;
    this.stderr = input.stderr ?? "";
    this.stdout = input.stdout ?? "";
    this.targetsCreated = input.targetsCreated ?? 0;
  }
}

export type BuiltSessionCleanupSnapshot = {
  readonly cleanupCause?: unknown;
  readonly directExitObserved: boolean;
  readonly lifecycle: BuiltSessionLifecycleState;
  readonly startDispatched: boolean;
};

const causeFailure = (
  cause: Cause.Cause<BuiltSessionAuthorityFailure>,
): BuiltSessionAuthorityFailure => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return (
    error ??
    new BuiltSessionAuthorityFailure({
      cleanupCause: Cause.squash(cause),
      message:
        "Built-session work did not settle through a typed provider outcome.",
      reason: "cleanup_unknown",
    })
  );
};

export const cleanupUnknownFailure = (
  snapshot: BuiltSessionCleanupSnapshot,
): BuiltSessionAuthorityFailure | undefined =>
  snapshot.cleanupCause !== undefined ||
  snapshot.lifecycle === "cleanup_unknown_fenced"
    ? new BuiltSessionAuthorityFailure({
        cleanupCause: snapshot.cleanupCause,
        message: "The built-session boundary cleanup outcome is unknown.",
        reason: "cleanup_unknown",
      })
    : undefined;

export const primaryFailureAfterCleanup = (
  snapshot: BuiltSessionCleanupSnapshot,
  cause: Cause.Cause<BuiltSessionAuthorityFailure>,
): BuiltSessionAuthorityFailure => {
  const failure = causeFailure(cause);
  if (
    !snapshot.directExitObserved &&
    snapshot.startDispatched &&
    (failure.reason === "cancelled" || failure.reason === "deadline")
  ) {
    return new BuiltSessionAuthorityFailure({
      message: "Cancellation raced an unresolved semantic exit.",
      reason: "cleanup_unknown",
    });
  }
  return failure;
};
import { Cause, Option } from "effect";

import type { BuiltSessionLifecycleState } from "./built-session-execution-lifecycle.js";
