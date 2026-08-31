/* eslint-disable max-lines-per-function, max-params -- SQLite lease transactions keep each invariant in one atomic boundary. */
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import { wrapStoreRead } from "../storage/store-effect.js";

import {
  MAX_PRIVATE_PROVIDER_CREDENTIALS,
  type PrivateProviderCredential,
  type PrivateProviderPoolFile,
} from "./pool-file.js";
import {
  MAX_PRIVATE_PROVIDER_POOL_FILES,
  type ProviderPoolStore,
} from "./pool-store.js";

export const PROVIDER_CREDENTIAL_LEASE_TTL_MS = 5 * 60 * 1000;
export const MAX_ACTIVE_PROVIDER_CREDENTIAL_LEASES =
  MAX_PRIVATE_PROVIDER_POOL_FILES * MAX_PRIVATE_PROVIDER_CREDENTIALS;

type LeaseState = "active" | "expired" | "released";
export type ProviderCredentialLease = {
  readonly acquiredAt: string;
  readonly credentialId: string;
  readonly expiresAt: string;
  readonly fencingEpoch: number;
  readonly leaseId: string;
  readonly model: string;
  readonly operationDigest: string;
  readonly operationId: string;
  readonly ownerKind: "pi-managed-session";
  readonly poolId: string;
  readonly providerId: string;
  readonly reason: "owner_released" | "ttl_expired" | null;
  readonly revision: number;
  readonly sessionId: string;
  readonly state: LeaseState;
  readonly updatedAt: string;
};

type AcquireInput = {
  readonly model: string;
  readonly operationId: string;
  readonly ownerKind: "pi-managed-session";
  readonly poolId: string;
  readonly providerId: string;
  readonly sessionId: string;
};
type ReleaseInput = {
  readonly expectedFencingEpoch: number;
  readonly expectedRevision: number;
  readonly leaseId: string;
  readonly operationId: string;
  readonly ownerKind: "pi-managed-session";
  readonly sessionId: string;
};
type HydrateInput = {
  readonly credentialId: string;
  readonly expectedFencingEpoch: number;
  readonly expectedRevision: number;
  readonly leaseId: string;
  readonly model: string;
  readonly ownerKind: "pi-managed-session";
  readonly poolId: string;
  readonly providerId: string;
  readonly sessionId: string;
};

const row = (value: Record<string, unknown>): ProviderCredentialLease => ({
  acquiredAt: String(value.acquired_at),
  credentialId: String(value.credential_id),
  expiresAt: String(value.expires_at),
  fencingEpoch: Number(value.fencing_epoch),
  leaseId: String(value.lease_id),
  model: String(value.model),
  operationDigest: String(value.operation_digest),
  operationId: String(value.operation_id),
  ownerKind: value.owner_kind as "pi-managed-session",
  poolId: String(value.pool_id),
  providerId: String(value.provider_id),
  reason: value.reason as ProviderCredentialLease["reason"],
  revision: Number(value.revision),
  sessionId: String(value.session_id),
  state: value.state as LeaseState,
  updatedAt: String(value.updated_at),
});
const conflict = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The provider credential lease request conflicts with durable authority.",
  );
const unavailable = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "No safe provider credential is available for the exact request.",
  );
const exactPool = (
  pools: readonly PrivateProviderPoolFile[],
  input: Pick<AcquireInput, "model" | "poolId" | "providerId">,
) =>
  pools.find(
    (pool) =>
      pool.poolId === input.poolId &&
      pool.providerId === input.providerId &&
      pool.model === input.model,
  );
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;
const validIdentifier = (value: string): boolean =>
  identifierPattern.test(value);
const validInput = (
  input: AcquireInput | HydrateInput | ReleaseInput,
): boolean =>
  input.ownerKind === "pi-managed-session" &&
  ("operationId" in input ? validIdentifier(input.operationId) : true) &&
  validIdentifier(input.sessionId) &&
  ("leaseId" in input ? validIdentifier(input.leaseId) : true) &&
  ("credentialId" in input ? validIdentifier(input.credentialId) : true) &&
  ("poolId" in input ? validIdentifier(input.poolId) : true) &&
  ("providerId" in input ? validIdentifier(input.providerId) : true) &&
  ("model" in input ? modelPattern.test(input.model) : true) &&
  ("expectedRevision" in input
    ? Number.isSafeInteger(input.expectedRevision) &&
      input.expectedRevision >= 1
    : true) &&
  ("expectedFencingEpoch" in input
    ? Number.isSafeInteger(input.expectedFencingEpoch) &&
      input.expectedFencingEpoch >= 1
    : true);
const invalidInput = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The provider credential lease request is invalid.",
  );
const validateInput = (
  input: AcquireInput | HydrateInput | ReleaseInput,
): Effect.Effect<void, NodeRuntimeError> =>
  validInput(input) ? Effect.void : Effect.fail(invalidInput());

const digestCanonical = (value: Record<string, unknown>): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
const acquireDigest = (input: AcquireInput): string =>
  digestCanonical({
    method: "acquire",
    model: input.model,
    ownerKind: input.ownerKind,
    poolId: input.poolId,
    providerId: input.providerId,
    sessionId: input.sessionId,
  });
const releaseDigest = (input: ReleaseInput): string =>
  digestCanonical({
    expectedFencingEpoch: input.expectedFencingEpoch,
    expectedRevision: input.expectedRevision,
    leaseId: input.leaseId,
    method: "release",
    ownerKind: input.ownerKind,
    sessionId: input.sessionId,
  });

const safeCredentials = (pool: PrivateProviderPoolFile, now: number) =>
  pool.credentials
    .filter(
      (credential) =>
        credential.available &&
        credential.auth.expires > now + PROVIDER_CREDENTIAL_LEASE_TTL_MS,
    )
    .toSorted((left, right) =>
      left.credentialId.localeCompare(right.credentialId),
    );

export type ProviderCredentialLeaseAuthority = {
  readonly acquire: (
    input: AcquireInput,
  ) => Effect.Effect<ProviderCredentialLease, NodeRuntimeError>;
  readonly activeCredentialIds: (
    poolId: string,
  ) => Effect.Effect<ReadonlySet<string>, NodeRuntimeError>;
  readonly hydrate: (
    input: HydrateInput,
  ) => Effect.Effect<PrivateProviderCredential["auth"], NodeRuntimeError>;
  readonly reconcile: Effect.Effect<number, NodeRuntimeError>;
  readonly release: (
    input: ReleaseInput,
  ) => Effect.Effect<ProviderCredentialLease, NodeRuntimeError>;
};

export const makeProviderCredentialLeaseAuthority = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  store: ProviderPoolStore,
  makeLeaseId: () => string = () => `provider_lease_${randomUUID()}`,
): ProviderCredentialLeaseAuthority => {
  const reconcileAt = (now: string) =>
    Number(
      database
        .prepare(
          "UPDATE provider_credential_leases SET state = 'expired', reason = 'ttl_expired', revision = revision + 1, fencing_epoch = fencing_epoch + 1, updated_at = ? WHERE state = 'active' AND expires_at <= ?",
        )
        .run(now, now).changes,
    );
  const transaction = <TResult>(operation: (now: string) => TResult) =>
    semaphore.withPermit(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        return yield* Effect.try({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_failed",
              "The provider credential lease authority is unavailable.",
            ),
          try: () => {
            database.exec("BEGIN IMMEDIATE");
            try {
              const result = operation(now);
              database.exec("COMMIT");
              return result;
            } catch (error) {
              database.exec("ROLLBACK");
              throw error;
            }
          },
        });
      }),
    );
  const requirePiSession = (sessionId: string) => {
    const session = database
      .prepare("SELECT runtime FROM sessions WHERE session_id = ?")
      .get(sessionId) as undefined | { readonly runtime: string };
    if (session?.runtime !== "pi") throw unavailable();
  };
  const findOperation = (operationId: string) =>
    database
      .prepare(
        "SELECT leases.*, operations.method AS operationMethod, operations.operation_digest AS replayDigest FROM provider_credential_lease_operations AS operations JOIN provider_credential_leases AS leases ON leases.lease_id = operations.lease_id WHERE operations.operation_id = ?",
      )
      .get(operationId) as
      | (Record<string, unknown> & {
          readonly operationMethod: string;
          readonly replayDigest: string;
        })
      | undefined;
  const recordOperation = (
    operationId: string,
    method: "acquire" | "release",
    operationDigest: string,
    leaseId: string,
    recordedAt: string,
  ) =>
    database
      .prepare(
        "INSERT INTO provider_credential_lease_operations(operation_id, method, operation_digest, lease_id, recorded_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(operationId, method, operationDigest, leaseId, recordedAt);
  const reconcile = transaction((now) => reconcileAt(now));
  return {
    acquire: (input) =>
      validateInput(input).pipe(
        Effect.andThen(store.list),
        Effect.flatMap((pools) =>
          transaction((now) => {
            reconcileAt(now);
            requirePiSession(input.sessionId);
            const operationDigest = acquireDigest(input);
            const replay = findOperation(input.operationId);
            if (replay !== undefined) {
              if (
                replay.operationMethod !== "acquire" ||
                replay.replayDigest !== operationDigest
              )
                throw conflict();
              return row(replay);
            }
            const ownerActive = database
              .prepare(
                "SELECT 1 FROM provider_credential_leases WHERE session_id = ? AND state = 'active'",
              )
              .get(input.sessionId);
            if (ownerActive !== undefined) throw conflict();
            const activeLeaseCount = Number(
              (
                database
                  .prepare(
                    "SELECT count(*) AS count FROM provider_credential_leases WHERE state = 'active'",
                  )
                  .get() as { readonly count: bigint | number }
              ).count,
            );
            if (activeLeaseCount >= MAX_ACTIVE_PROVIDER_CREDENTIAL_LEASES)
              throw unavailable();
            const pool = exactPool(pools, input);
            if (pool === undefined) throw unavailable();
            const active = new Set(
              database
                .prepare(
                  "SELECT credential_id FROM provider_credential_leases WHERE pool_id = ? AND state = 'active'",
                )
                .all(input.poolId)
                .map((entry) =>
                  String((entry as Record<string, unknown>).credential_id),
                ),
            );
            const candidates = safeCredentials(pool, Date.parse(now));
            const credential = candidates.find(
              (candidate) => !active.has(candidate.credentialId),
            );
            if (credential === undefined) throw unavailable();
            const leaseId = makeLeaseId();
            if (!validIdentifier(leaseId)) throw invalidInput();
            const expiresAt = new Date(
              Date.parse(now) + PROVIDER_CREDENTIAL_LEASE_TTL_MS,
            ).toISOString();
            database
              .prepare(
                "INSERT INTO provider_credential_leases(lease_id, operation_id, operation_digest, owner_kind, session_id, pool_id, provider_id, credential_id, model, state, reason, revision, fencing_epoch, acquired_at, expires_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, 1, 1, ?, ?, ?)",
              )
              .run(
                leaseId,
                input.operationId,
                operationDigest,
                input.ownerKind,
                input.sessionId,
                input.poolId,
                input.providerId,
                credential.credentialId,
                input.model,
                now,
                expiresAt,
                now,
              );
            recordOperation(
              input.operationId,
              "acquire",
              operationDigest,
              leaseId,
              now,
            );
            return row(
              database
                .prepare(
                  "SELECT * FROM provider_credential_leases WHERE lease_id = ?",
                )
                .get(leaseId) as Record<string, unknown>,
            );
          }),
        ),
      ),
    activeCredentialIds: (poolId) =>
      (validIdentifier(poolId) ? reconcile : Effect.fail(invalidInput())).pipe(
        Effect.flatMap(() =>
          wrapStoreRead(
            () =>
              new Set(
                database
                  .prepare(
                    "SELECT credential_id FROM provider_credential_leases WHERE pool_id = ? AND state = 'active'",
                  )
                  .all(poolId)
                  .map((entry) =>
                    String((entry as Record<string, unknown>).credential_id),
                  ),
              ),
          ),
        ),
      ),
    hydrate: (input) =>
      validateInput(input).pipe(
        Effect.andThen(store.list),
        Effect.flatMap((pools) =>
          transaction((now) => {
            reconcileAt(now);
            requirePiSession(input.sessionId);
            const leaseValue = database
              .prepare(
                "SELECT * FROM provider_credential_leases WHERE lease_id = ?",
              )
              .get(input.leaseId) as Record<string, unknown> | undefined;
            if (leaseValue === undefined) throw unavailable();
            const lease = row(leaseValue);
            if (
              lease.state !== "active" ||
              lease.ownerKind !== input.ownerKind ||
              lease.sessionId !== input.sessionId ||
              lease.poolId !== input.poolId ||
              lease.providerId !== input.providerId ||
              lease.credentialId !== input.credentialId ||
              lease.model !== input.model ||
              lease.revision !== input.expectedRevision ||
              lease.fencingEpoch !== input.expectedFencingEpoch
            )
              throw unavailable();
            const pool = exactPool(pools, input);
            const credential =
              pool === undefined
                ? undefined
                : safeCredentials(pool, Date.parse(now)).find(
                    (candidate) =>
                      candidate.credentialId === input.credentialId,
                  );
            if (credential === undefined) throw unavailable();
            return credential.auth;
          }),
        ),
      ),
    reconcile,
    release: (input) =>
      validateInput(input).pipe(
        Effect.andThen(
          transaction((now) => {
            reconcileAt(now);
            requirePiSession(input.sessionId);
            const operationDigest = releaseDigest(input);
            const releaseReplay = findOperation(input.operationId);
            if (releaseReplay !== undefined) {
              if (
                releaseReplay.operationMethod !== "release" ||
                releaseReplay.replayDigest !== operationDigest
              )
                throw conflict();
              return row(releaseReplay);
            }
            const result = database
              .prepare(
                "UPDATE provider_credential_leases SET state = 'released', reason = 'owner_released', revision = revision + 1, fencing_epoch = fencing_epoch + 1, updated_at = ? WHERE lease_id = ? AND owner_kind = ? AND session_id = ? AND state = 'active' AND revision = ? AND fencing_epoch = ?",
              )
              .run(
                now,
                input.leaseId,
                input.ownerKind,
                input.sessionId,
                input.expectedRevision,
                input.expectedFencingEpoch,
              );
            if (result.changes !== 1) throw conflict();
            recordOperation(
              input.operationId,
              "release",
              operationDigest,
              input.leaseId,
              now,
            );
            return row(
              database
                .prepare(
                  "SELECT * FROM provider_credential_leases WHERE lease_id = ?",
                )
                .get(input.leaseId) as Record<string, unknown>,
            );
          }),
        ),
      ),
  };
};
