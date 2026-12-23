import { createHash } from "node:crypto";

import { Effect, Ref, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type {
  PiRpcAuthorizationProjection,
  PiRpcPermitTerminalReason,
} from "../../authorization/index.js";

import type { PiRpcRuntimeProbeApplication } from "./probe-contract.js";

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const identifier = (prefix: string, seed: string): string =>
  `${prefix}_${digest(seed).slice(0, 48)}`;

export const lifecycleCommand = (
  phase: "dispatch" | "issue" | "settle" | "start",
  seed: string,
): string => identifier(`pi_rpc_probe_${phase}`, seed);

export type PiRpcProbeIdentity = {
  readonly fenceId: string;
  readonly permitId: string;
  readonly runtimeSessionId: string;
  readonly seed: string;
};

export const probeIdentity = (
  commandId: string,
  authorization: PiRpcAuthorizationProjection,
): PiRpcProbeIdentity => {
  const seed = digest({
    authorizationRevision: authorization.revision,
    closureSha256: authorization.artifact.closureSha256,
    commandId,
  });
  return {
    fenceId: identifier("fence_pi_rpc_probe", seed),
    permitId: identifier("permit_pi_rpc_probe", seed),
    runtimeSessionId: identifier("session_pi_rpc_probe", seed),
    seed,
  };
};

export const permitIdentity = (
  authorization: PiRpcAuthorizationProjection,
) => ({
  authorizationRevision: authorization.revision,
  closureSha256: authorization.artifact.closureSha256,
  entrySha256: authorization.artifact.entrySha256,
  interpreterSha256: authorization.artifact.interpreterSha256,
  policy: {
    adapterVersion: authorization.adapterVersion,
    conversationPolicyRevision: authorization.conversationPolicyRevision,
    vouchPolicyRevision: authorization.vouchPolicyRevision,
  },
});

export const requestDigest = (
  phase: "dispatch" | "issue" | "settle" | "start",
  value: unknown,
): string => digest({ phase, value });

export type PiRpcProbePermitLifecycle = {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly identity: PiRpcProbeIdentity;
  readonly settled: Ref.Ref<boolean>;
  readonly settlementLock: Semaphore.Semaphore;
};

export const makePiRpcProbePermitLifecycle = Effect.fn(
  "PiRpcRuntimeProbe.makePermitLifecycle",
)(function* (input: {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly identity: PiRpcProbeIdentity;
}): Effect.fn.Return<PiRpcProbePermitLifecycle> {
  return {
    ...input,
    settled: yield* Ref.make(false),
    settlementLock: yield* Semaphore.make(1),
  };
});

export const settlePiRpcProbePermitOnce = Effect.fn(
  "PiRpcRuntimeProbe.settlePermit",
)(
  (
    lifecycle: PiRpcProbePermitLifecycle,
    reason: PiRpcPermitTerminalReason,
  ): Effect.Effect<void, NodeRuntimeError> =>
    Effect.uninterruptible(
      lifecycle.settlementLock.withPermit(
        Effect.gen(function* () {
          if (yield* Ref.get(lifecycle.settled)) return;
          yield* lifecycle.application.database.settlePiRpcIntegrationPermit({
            commandId: lifecycleCommand("settle", lifecycle.identity.seed),
            permitId: lifecycle.identity.permitId,
            reason,
            requestDigest: requestDigest("settle", {
              permitId: lifecycle.identity.permitId,
              reason,
            }),
          });
          yield* Ref.set(lifecycle.settled, true);
        }),
      ),
    ),
);

export type PiRpcProbePermitIssueInput = {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly identity: PiRpcProbeIdentity;
  readonly scopeCommandId: string;
};

const issuePermit = (input: PiRpcProbePermitIssueInput) => {
  const common = {
    ...permitIdentity(input.authorization),
    permitId: input.identity.permitId,
  };
  return input.application.database.issuePiRpcIntegrationPermit({
    ...common,
    commandId: lifecycleCommand("issue", input.identity.seed),
    fenceId: input.identity.fenceId,
    ownerKind: "pi-rpc-probe",
    requestDigest: requestDigest("issue", {
      ...common,
      fenceId: input.identity.fenceId,
      runtimeSessionId: input.identity.runtimeSessionId,
      scopeCommandId: input.scopeCommandId,
    }),
    runtimeSessionId: input.identity.runtimeSessionId,
    scopeCommandId: input.scopeCommandId,
  });
};

const dispatchPermit = (lifecycle: PiRpcProbePermitLifecycle) =>
  lifecycle.application.database.dispatchPiRpcIntegrationPermit({
    commandId: lifecycleCommand("dispatch", lifecycle.identity.seed),
    permitId: lifecycle.identity.permitId,
    requestDigest: requestDigest("dispatch", {
      permitId: lifecycle.identity.permitId,
    }),
  });

const duplicatePermitCommand = (phase: "dispatch" | "issue") =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The Pi RPC probe ${phase} command was already delivered; duplicate process launch is denied.`,
    true,
  );

const issueAndDispatchAtomic = Effect.fn(
  "PiRpcRuntimeProbe.issueAndDispatchAtomic",
)(function* (
  input: PiRpcProbePermitIssueInput,
  lifecycle: PiRpcProbePermitLifecycle,
): Effect.fn.Return<PiRpcProbePermitLifecycle, NodeRuntimeError> {
  const issued = yield* issuePermit(input);
  if (issued.delivery === "duplicate")
    return yield* Effect.fail(duplicatePermitCommand("issue"));
  const dispatched = yield* Effect.result(dispatchPermit(lifecycle));
  if (dispatched._tag === "Failure") {
    yield* settlePiRpcProbePermitOnce(lifecycle, "failed");
    return yield* Effect.fail(dispatched.failure);
  }
  if (dispatched.success.delivery === "duplicate") {
    yield* settlePiRpcProbePermitOnce(lifecycle, "failed");
    return yield* Effect.fail(duplicatePermitCommand("dispatch"));
  }
  return lifecycle;
});

export const issueAndDispatchPiRpcProbePermit = Effect.fn(
  "PiRpcRuntimeProbe.issueAndDispatch",
)(function* (
  input: PiRpcProbePermitIssueInput,
): Effect.fn.Return<PiRpcProbePermitLifecycle, NodeRuntimeError> {
  const lifecycle = yield* makePiRpcProbePermitLifecycle({
    application: input.application,
    authorization: input.authorization,
    identity: input.identity,
  });
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const dispatched = yield* issueAndDispatchAtomic(input, lifecycle);
      yield* restore(Effect.yieldNow);
      return dispatched;
    }),
  ).pipe(
    Effect.onInterrupt(() => settlePiRpcProbePermitOnce(lifecycle, "failed")),
  );
});
