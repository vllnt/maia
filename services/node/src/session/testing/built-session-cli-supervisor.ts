/**
 * Thin Effect client of the private built-session execution authority.
 * This slice has no qualified kernel empty-proof provider. Public calls
 * return platform_unsupported before a helper or target exists.
 */
import { Effect } from "effect";

import {
  BuiltSessionExecutionAuthority,
  platformBuiltSessionAuthorityLayer,
} from "./built-session-execution-authority.js";
import {
  BuiltSessionAuthorityFailure,
  type BuiltSessionFailureReason,
} from "./built-session-execution-failure.js";
import {
  type DecodedSupervisedCliRequest,
  decodeSupervisedCliRequest,
} from "./built-session-execution-input.js";

export type SupervisedCliFailureReason = BuiltSessionFailureReason;

export type SupervisedCliOutput = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};

export type SupervisedCliRequest = DecodedSupervisedCliRequest;

export const supervisedCliSettlementBoundMs = (
  request: SupervisedCliRequest,
): number =>
  request.deadlineMilliseconds +
  request.forceKillAfterMilliseconds +
  request.postKillWaitMilliseconds +
  request.streamSettleMilliseconds;

const cleanupReserve = (request: SupervisedCliRequest): number =>
  request.forceKillAfterMilliseconds +
  request.postKillWaitMilliseconds +
  request.streamSettleMilliseconds;

const invalidSupervisorRequest = () =>
  new BuiltSessionAuthorityFailure({
    message: "The public supervisor request is invalid.",
    reason: "spawn",
  });

const decodeRequest = (raw: SupervisedCliRequest) =>
  decodeSupervisedCliRequest(raw).pipe(
    Effect.mapError(invalidSupervisorRequest),
  );

const invocationRequest = (request: SupervisedCliRequest) => ({
  abortSignal: request.abortSignal,
  allowTestProvider: request.allowTestProvider,
  cleanupReserveMilliseconds: cleanupReserve(request),
  cliArguments: request.cliArguments,
  environment: request.environment,
  maximumTotalMilliseconds: supervisedCliSettlementBoundMs(request),
  maxOutputBytes: request.maxOutputBytes,
  ownerKind: "built-session-cli" as const,
  program: request.program,
  rootPath: request.rootPath,
  sessionAuthorityId: request.sessionAuthorityId,
  stdin: request.stdin,
});

const runWithAuthority = Effect.fn(
  "BuiltSessionCliSupervisor.runWithAuthority",
)(function* (raw: SupervisedCliRequest) {
  const request = yield* decodeRequest(raw);
  if (request.deadlineMilliseconds <= 0) {
    return yield* Effect.fail(
      new BuiltSessionAuthorityFailure({
        message: "The public execution budget must be positive.",
        reason: "spawn",
      }),
    );
  }
  const authority = yield* BuiltSessionExecutionAuthority;
  return yield* authority.runInvocation(invocationRequest(request));
});

export const runSupervisedCli = Effect.fn("BuiltSessionCliSupervisor.run")(
  function* (request: SupervisedCliRequest) {
    return yield* runWithAuthority(request).pipe(
      Effect.provide(platformBuiltSessionAuthorityLayer),
    );
  },
);

export { BuiltSessionAuthorityFailure as SupervisedCliFailure } from "./built-session-execution-failure.js";
export { builtSessionExecutionLimits as defaultSupervisedCliLimits } from "./built-session-execution-policy.js";
