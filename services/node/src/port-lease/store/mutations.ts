import type { DatabaseSync } from "node:sqlite";

import {
  PORT_LEASE_AGGREGATE_TYPE,
  PORT_LEASE_SCHEMA_VERSION,
  type PortLease,
  portLeaseAcquireResultSchema,
  portLeaseReleaseResultSchema,
  portLeaseRenewResultSchema,
  portLeaseSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { requireLeaseAdmission } from "../../session-guard/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import type {
  PortLeaseCommandIdentity,
  PortLeaseMutationRequest,
  PortLeaseResult,
} from "./contract.js";
import {
  PORT_LEASE_KIND,
  readSessionState,
  requireStoredPortLease,
  TERMINAL_SESSION_STATES,
} from "./records.js";

export type PortLeaseMutationContext = {
  readonly database: DatabaseSync;
  readonly identity: PortLeaseCommandIdentity;
  /** Instance id of the Node granting a lease. */
  readonly nodeEpoch: string;
  readonly now: string;
  /** A Session acting through its own credential renews and releases no lease but its own. */
  readonly sessionOwner?: string;
  readonly ttlMilliseconds: number;
};
type AcquireRequest = Extract<
  PortLeaseMutationRequest,
  { readonly method: "port.lease.acquire" }
>;
type RenewRequest = Extract<
  PortLeaseMutationRequest,
  { readonly method: "port.lease.renew" }
>;
type ReleaseRequest = Extract<
  PortLeaseMutationRequest,
  { readonly method: "port.lease.release" }
>;
/** What the selector granted; the owner comes from the request or the caller. */
export type PortLeaseGrant = {
  readonly leaseId: string;
  readonly owner: PortLease["owner"];
  readonly ports: readonly number[];
};

const nothing: null = JSON.parse("null");

const later = (now: string, milliseconds: number): string =>
  new Date(Date.parse(now) + milliseconds).toISOString();

const resultFromCommand = (
  request: PortLeaseMutationRequest,
  commandId: string,
  persisted: PersistedCommandResult,
): PortLeaseResult => {
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  const stored: { readonly lease: unknown } = JSON.parse(persisted.resultJson);
  const common = {
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    lease: portLeaseSchema.parse(stored.lease),
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
  };
  switch (request.method) {
    case "port.lease.acquire":
      return portLeaseAcquireResultSchema.parse(common);
    case "port.lease.release":
      return portLeaseReleaseResultSchema.parse(common);
    case "port.lease.renew":
      return portLeaseRenewResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
      });
  }
};

/** The recorded answer to a command id already used, so a retry changes nothing. */
export const replayPortLeaseMutation = (
  database: DatabaseSync,
  identity: PortLeaseCommandIdentity,
  request: PortLeaseMutationRequest,
): PortLeaseResult | undefined => {
  const existing = findPersistedCommand(database, identity);
  return existing === undefined
    ? undefined
    : resultFromCommand(request, identity.commandId, existing);
};

type CommitInput = {
  readonly eventType: string;
  readonly expectedRevision: bigint;
  readonly lease: PortLease;
  readonly mutate: () => void;
  readonly request: PortLeaseMutationRequest;
};

const journalInput = (
  identity: PortLeaseCommandIdentity,
  input: CommitInput,
) => {
  const { eventType, expectedRevision, lease } = input;
  return {
    ...identity,
    aggregateId: lease.leaseId,
    aggregateType: PORT_LEASE_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      leaseId: lease.leaseId,
      owner: lease.owner,
      ports: lease.ports,
      state: lease.state,
    }),
    eventType,
    expectedRevision,
    resultJson: JSON.stringify({ lease }),
    targetId: lease.leaseId,
    targetType: PORT_LEASE_AGGREGATE_TYPE,
  };
};

const commit = (
  context: PortLeaseMutationContext,
  input: CommitInput,
): PortLeaseResult => {
  const { database, identity, now } = context;
  const persisted = commitCommandWithMutation({
    database,
    input: journalInput(identity, input),
    mutate: input.mutate,
    recordedAt: now,
  });
  return resultFromCommand(input.request, identity.commandId, persisted);
};

/** A Session owner must exist and must not have ended. */
export const requireLiveOwner = (
  database: DatabaseSync,
  owner: PortLease["owner"],
): void => {
  if (owner.kind !== "session") return;
  const state = readSessionState(database, owner.sessionId);
  if (state === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session does not exist.",
    );
  if (TERMINAL_SESSION_STATES.has(state))
    throw makeNodeRuntimeError(
      "port_lease_conflict",
      "The Session has ended, so it cannot own a new port lease.",
    );
};

/** The column values every key row of a new lease shares. */
const sharedColumns = (context: PortLeaseMutationContext, lease: PortLease) => [
  context.identity.commandId,
  lease.owner.kind,
  lease.owner.kind === "session"
    ? lease.owner.sessionId
    : lease.owner.principalId,
  lease.purpose,
  lease.grantedAt,
  lease.expiresAt,
  lease.updatedAt,
  context.nodeEpoch,
];

/** One row per granted port, each carrying the lease it belongs to. */
const insertGrant = (
  context: PortLeaseMutationContext,
  lease: PortLease,
): void => {
  const insert = context.database.prepare(
    `INSERT INTO leases(lease_id, position, kind, key, command_id, owner_kind,
      owner_id, purpose, granted_at, expires_at, updated_at, node_epoch,
      state, end_reason, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, 1)`,
  );
  const shared = sharedColumns(context, lease);
  lease.ports.forEach((port, position) => {
    insert.run(
      lease.leaseId,
      position,
      PORT_LEASE_KIND,
      String(port),
      ...shared,
    );
  });
};

/** A concurrent writer took a granted port first; the caller may retry. */
const holdOrConflict = (
  context: PortLeaseMutationContext,
  lease: PortLease,
): void => {
  requireLiveOwner(context.database, lease.owner);
  if (lease.owner.kind === "session")
    requireLeaseAdmission(context.database, lease.owner.sessionId);
  try {
    insertGrant(context, lease);
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed"))
      throw makeNodeRuntimeError(
        "port_lease_conflict",
        "Another lease took a granted port first.",
        true,
      );
    throw error;
  }
};

export const acquirePortLease = (
  context: PortLeaseMutationContext,
  request: AcquireRequest,
  grant: PortLeaseGrant,
): PortLeaseResult => {
  const lease = portLeaseSchema.parse({
    expiresAt: later(context.now, context.ttlMilliseconds),
    grantedAt: context.now,
    leaseId: grant.leaseId,
    owner: grant.owner,
    ports: grant.ports,
    purpose: request.parameters.purpose,
    revision: "1",
    schemaVersion: PORT_LEASE_SCHEMA_VERSION,
    state: "active",
    updatedAt: context.now,
  });
  return commit(context, {
    eventType: "port.lease.acquired",
    expectedRevision: 0n,
    lease,
    mutate: () => {
      holdOrConflict(context, lease);
    },
    request,
  });
};

/** The next revision; a clock that stepped back never moves `updatedAt` backward. */
const advance = (lease: PortLease, change: Partial<PortLease>, now: string) =>
  portLeaseSchema.parse({
    ...lease,
    ...change,
    revision: (BigInt(lease.revision) + 1n).toString(),
    updatedAt: now > lease.updatedAt ? now : lease.updatedAt,
  });

const requireRenewable = (lease: PortLease, request: RenewRequest): void => {
  if (lease.state === "expired")
    throw makeNodeRuntimeError(
      "port_lease_expired",
      "The port lease expired before it was renewed.",
    );
  if (lease.state !== "active")
    throw makeNodeRuntimeError(
      "port_lease_conflict",
      "The port lease has ended.",
    );
  if (lease.revision !== request.parameters.expectedRevision)
    throw makeNodeRuntimeError(
      "port_lease_conflict",
      "The port lease changed since the expected revision.",
      true,
    );
};

/** Compare-and-set on the revision `next` advanced from, across every key row. */
const updateLease = (database: DatabaseSync, next: PortLease): void => {
  const changed = database
    .prepare(
      `UPDATE leases SET state = ?, end_reason = ?, expires_at = ?,
        revision = revision + 1, updated_at = ?
       WHERE lease_id = ? AND revision = ?`,
    )
    .run(
      next.state,
      next.endReason ?? nothing,
      next.expiresAt,
      next.updatedAt,
      next.leaseId,
      Number(next.revision) - 1,
    );
  if (Number(changed.changes) !== next.ports.length)
    throw makeNodeRuntimeError(
      "port_lease_conflict",
      "The port lease changed during the request.",
      true,
    );
};

/** Another owner's lease is not found for a Session, so a credential learns nothing about it. */
const requireSessionOwnLease = (
  context: PortLeaseMutationContext,
  lease: PortLease,
): void => {
  if (
    context.sessionOwner === undefined ||
    (lease.owner.kind === "session" &&
      lease.owner.sessionId === context.sessionOwner)
  )
    return;
  throw makeNodeRuntimeError(
    "port_lease_not_found",
    "The port lease does not exist.",
  );
};

export const renewPortLease = (
  context: PortLeaseMutationContext,
  request: RenewRequest,
): PortLeaseResult => {
  const { lease } = requireStoredPortLease(
    context.database,
    request.parameters.leaseId,
  );
  requireSessionOwnLease(context, lease);
  requireRenewable(lease, request);
  const next = advance(
    lease,
    { expiresAt: later(context.now, context.ttlMilliseconds) },
    context.now,
  );
  return commit(context, {
    eventType: "port.lease.renewed",
    expectedRevision: BigInt(lease.revision),
    lease: next,
    mutate: () => {
      updateLease(context.database, next);
    },
    request,
  });
};

/** Ends an active lease; an ended lease records the request and keeps its state. */
export const releasePortLease = (
  context: PortLeaseMutationContext,
  request: ReleaseRequest,
): PortLeaseResult => {
  const { lease } = requireStoredPortLease(
    context.database,
    request.parameters.leaseId,
  );
  requireSessionOwnLease(context, lease);
  const next = advance(
    lease,
    lease.state === "active"
      ? { endReason: "owner_released", state: "released" }
      : {},
    context.now,
  );
  return commit(context, {
    eventType:
      lease.state === "active"
        ? "port.lease.released"
        : "port.lease.release.repeated",
    expectedRevision: BigInt(lease.revision),
    lease: next,
    mutate: () => {
      updateLease(context.database, next);
    },
    request,
  });
};
