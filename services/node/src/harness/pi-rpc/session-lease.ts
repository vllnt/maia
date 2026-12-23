import { createHash } from "node:crypto";

import { Effect } from "effect";

import type {
  ProviderCredentialLease,
  ProviderCredentialLeaseAuthority,
} from "../../provider/index.js";
import type { PiManagedSessionActivationInput } from "../pi-managed/index.js";

import { writePiRpcAuthFile } from "./auth-file/index.js";
import { type PiRpcFailure, piRpcFailure } from "./contract/index.js";
import type { PiRpcCleanupOutcome } from "./runtime-probe/index.js";

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

const leaseFailure = (): PiRpcFailure =>
  piRpcFailure(
    "invalid_request",
    "The Pi RPC provider credential lease could not be hydrated.",
  );

const mapLeaseError = () => leaseFailure();

const acquireLeaseOperationId = (
  activation: PiManagedSessionActivationInput,
): string =>
  `pi.rpc.lease.acquire.${digest(`${activation.commandId}:${activation.activationAttemptId}`)}`;

const releaseLeaseOperationId = (lease: ProviderCredentialLease): string =>
  `pi.rpc.lease.release.${digest(`${lease.leaseId}:${String(lease.revision)}:${String(lease.fencingEpoch)}`)}`;

const leaseAcquireInput = (activation: PiManagedSessionActivationInput) => ({
  model: activation.provider.model,
  operationId: acquireLeaseOperationId(activation),
  ownerKind: "pi-managed-session" as const,
  poolId: activation.provider.poolId,
  providerId: activation.provider.providerId,
  sessionId: activation.sessionId,
});

export const hydratePiRpcProviderAuth = Effect.fn("PiRpcSession.hydrateAuth")(
  function* (input: {
    readonly activation: PiManagedSessionActivationInput;
    readonly agentDirectory: string;
    readonly providerLeases: ProviderCredentialLeaseAuthority;
  }) {
    const { activation, agentDirectory, providerLeases } = input;
    const lease = yield* providerLeases
      .acquire(leaseAcquireInput(activation))
      .pipe(Effect.mapError(mapLeaseError));
    const auth = yield* providerLeases
      .hydrate({
        credentialId: lease.credentialId,
        expectedFencingEpoch: lease.fencingEpoch,
        expectedRevision: lease.revision,
        leaseId: lease.leaseId,
        model: lease.model,
        ownerKind: lease.ownerKind,
        poolId: lease.poolId,
        providerId: lease.providerId,
        sessionId: lease.sessionId,
      })
      .pipe(Effect.mapError(mapLeaseError));
    yield* writePiRpcAuthFile(
      agentDirectory,
      activation.provider.providerId,
      auth,
    );
    return lease;
  },
);

export const releasePiRpcProviderLease = (
  authority: ProviderCredentialLeaseAuthority,
  lease: ProviderCredentialLease,
) =>
  authority
    .release({
      expectedFencingEpoch: lease.fencingEpoch,
      expectedRevision: lease.revision,
      leaseId: lease.leaseId,
      operationId: releaseLeaseOperationId(lease),
      ownerKind: lease.ownerKind,
      sessionId: lease.sessionId,
    })
    .pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        Effect.logError(
          "maia.node.pi_rpc_provider_lease_release_failed",
          new Map<string, unknown>([["code", error.code]]),
        ),
      ),
    );

export const releasePiRpcProviderLeaseAfterCleanup = (
  authority: ProviderCredentialLeaseAuthority,
  lease: ProviderCredentialLease,
  cleanup: Effect.Effect<PiRpcCleanupOutcome>,
) =>
  cleanup.pipe(
    Effect.flatMap((outcome) =>
      outcome.state === "clean"
        ? releasePiRpcProviderLease(authority, lease)
        : Effect.logError(
            "maia.node.pi_rpc_provider_lease_preserved_after_uncertain_cleanup",
            new Map<string, unknown>([["state", outcome.state]]),
          ),
    ),
    Effect.asVoid,
  );
