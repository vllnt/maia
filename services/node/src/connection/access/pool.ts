import {
  CONNECTION_SCHEMA_VERSION,
  type ConnectionPool,
  connectionPoolSchema,
  type ConnectionPoolSetPreviewResult,
  connectionPoolSetPreviewResultSchema,
} from "@maiaos/protocol";

import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import type {
  ConnectionRequest,
  ConnectionStoreContext,
} from "../records/index.js";

import {
  accessConflict,
  consumePreview,
  digestOf,
  issued,
  readPreview,
  retainPreview,
  sha256,
  staleProof,
  withinWindow,
} from "./preview.js";
import {
  findGrant,
  findPool,
  insertPool,
  POOL_AGGREGATE_TYPE,
  poolIdFor,
  requireExistingScope,
  updatePool,
} from "./record.js";

export type PoolPreviewRequest = Extract<
  ConnectionRequest,
  { method: "connection.pool.set.preview" }
>;
export type PoolConfirmRequest = Extract<
  ConnectionRequest,
  { method: "connection.pool.set.confirm" }
>;
type PoolInput = (PoolConfirmRequest | PoolPreviewRequest)["parameters"];

/** Members in code-unit order: one pool has one canonical form. */
const canonicalMembers = (members: readonly string[]): readonly string[] =>
  members.toSorted();

const poolBinding = (
  actorId: string,
  parameters: PoolInput,
  expectedRevision: string,
) => ({
  actorId,
  commandId: parameters.commandId,
  expectedRevision,
  members: canonicalMembers(parameters.members),
  method: "connection.pool.set.confirm",
  mode: parameters.mode,
  scope: { id: parameters.scope.id, kind: parameters.scope.kind },
});

export const poolIdentity = (actorId: string, request: PoolConfirmRequest) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: sha256(
    JSON.stringify({
      ...poolBinding(
        actorId,
        request.parameters,
        request.parameters.expectedRevision,
      ),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});

/** A pool picks among accounts granted to its own scope; a revoked or missing grant fails closed. */
const requireGrantedMembers = (
  context: ConnectionStoreContext,
  parameters: PoolInput,
): void => {
  const missing = parameters.members.find(
    (connectionId) =>
      findGrant(context.database, connectionId, parameters.scope)?.state !==
      "active",
  );
  if (missing !== undefined)
    throw accessConflict(
      `Account ${missing} is not granted to that scope; grant it before adding it to the pool.`,
    );
};

const sameMembers = (
  left: readonly string[],
  right: readonly string[],
): boolean =>
  left.length === right.length &&
  left.every((member, index) => member === right[index]);

const firstPool = (
  context: ConnectionStoreContext,
  parameters: PoolInput,
): ConnectionPool => {
  if (parameters.mode === "off")
    throw accessConflict("The scope has no pool to turn off.");
  return connectionPoolSchema.parse({
    createdAt: context.now,
    members: canonicalMembers(parameters.members),
    mode: parameters.mode,
    poolId: poolIdFor(parameters.scope),
    revision: "1",
    schemaVersion: CONNECTION_SCHEMA_VERSION,
    scope: parameters.scope,
    updatedAt: context.now,
  });
};

/** The first request creates a pool and later ones change it or turn it `off`; repeating the current pool conflicts. */
const nextPool = (
  context: ConnectionStoreContext,
  parameters: PoolInput,
  current: ConnectionPool | undefined,
): ConnectionPool => {
  if (current === undefined) return firstPool(context, parameters);
  const members = canonicalMembers(parameters.members);
  if (current.mode === parameters.mode && sameMembers(current.members, members))
    throw accessConflict("The pool already has that mode and those members.");
  if (context.now < current.updatedAt)
    throw accessConflict("The pool changed after this moment.");
  return connectionPoolSchema.parse({
    ...current,
    members,
    mode: parameters.mode,
    revision: advanceSignedSqliteInteger(BigInt(current.revision)).toString(),
    updatedAt: context.now,
  });
};

export const previewPool = (
  context: ConnectionStoreContext,
  request: PoolPreviewRequest,
): ConnectionPoolSetPreviewResult =>
  inImmediateTransaction(context.database, () => {
    const { parameters } = request;
    requireExistingScope(context.database, parameters.scope);
    requireGrantedMembers(context, parameters);
    const current = findPool(context.database, parameters.scope);
    nextPool(context, parameters, current);
    const expectedRevision = current?.revision ?? "0";
    const value = connectionPoolSetPreviewResultSchema.parse({
      ...parameters,
      ...issued(context),
      expectedRevision,
      inputDigest: digestOf(
        poolBinding(context.actorId, parameters, expectedRevision),
      ),
      members: canonicalMembers(parameters.members),
      method: "connection.pool.set.preview",
      ...(current === undefined ? {} : { current }),
    });
    return retainPreview(context.database, value);
  });

const requirePoolProof = (
  context: ConnectionStoreContext,
  request: PoolConfirmRequest,
): void => {
  const { parameters } = request;
  const preview = readPreview(context.database, parameters.proof);
  if (
    preview.method !== "connection.pool.set.preview" ||
    preview.actorId !== context.actorId ||
    preview.commandId !== parameters.commandId ||
    preview.expectedRevision !== parameters.expectedRevision ||
    preview.inputDigest !== parameters.inputDigest ||
    preview.inputDigest !==
      digestOf(
        poolBinding(context.actorId, parameters, parameters.expectedRevision),
      ) ||
    !withinWindow(context.now, preview)
  )
    throw staleProof();
};

const poolCommand = (
  context: ConnectionStoreContext,
  request: PoolConfirmRequest,
  pool: ConnectionPool,
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...poolIdentity(context.actorId, request),
  aggregateId: pool.poolId,
  aggregateType: POOL_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    members: pool.members,
    mode: pool.mode,
    poolId: pool.poolId,
    scope: pool.scope,
  }),
  eventType: "connection.pool.changed",
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    expectedRevision: request.parameters.expectedRevision,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
    pool,
  }),
  targetId: pool.poolId,
  targetType: POOL_AGGREGATE_TYPE,
});

/** One transaction checks the proof, compares-and-sets the pool, and records its receipt. */
export const commitPool = (
  context: ConnectionStoreContext,
  request: PoolConfirmRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    const { parameters } = request;
    requirePoolProof(context, request);
    requireExistingScope(context.database, parameters.scope);
    requireGrantedMembers(context, parameters);
    const current = findPool(context.database, parameters.scope);
    if ((current?.revision ?? "0") !== parameters.expectedRevision)
      throw accessConflict(
        "The pool changed since the preview; preview the change again.",
      );
    const pool = nextPool(context, parameters, current);
    if (current === undefined) insertPool(context.database, pool);
    else updatePool(context.database, pool, parameters.expectedRevision);
    consumePreview(context.database, parameters.proof);
    return commitCommandInCurrentTransaction(
      context.database,
      poolCommand(context, request, pool),
      context.now,
    );
  });
