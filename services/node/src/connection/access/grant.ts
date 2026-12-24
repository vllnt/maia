import type { DatabaseSync } from "node:sqlite";

import {
  CONNECTION_SCHEMA_VERSION,
  type ConnectionGrant,
  connectionGrantSchema,
  type ConnectionGrantSetPreviewResult,
  connectionGrantSetPreviewResultSchema,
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
  GRANT_AGGREGATE_TYPE,
  grantIdFor,
  insertGrant,
  requireExistingScope,
  updateGrant,
} from "./record.js";

export type GrantPreviewRequest = Extract<
  ConnectionRequest,
  { method: "connection.grant.set.preview" }
>;
export type GrantConfirmRequest = Extract<
  ConnectionRequest,
  { method: "connection.grant.set.confirm" }
>;
type GrantInput = (GrantConfirmRequest | GrantPreviewRequest)["parameters"];

/** The exact intent a confirmation must repeat, at the revision the preview read. */
const grantBinding = (
  actorId: string,
  parameters: GrantInput,
  expectedRevision: string,
) => ({
  actorId,
  commandId: parameters.commandId,
  connectionId: parameters.connectionId,
  expectedRevision,
  granted: parameters.granted,
  method: "connection.grant.set.confirm",
  scope: { id: parameters.scope.id, kind: parameters.scope.kind },
});

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
export const grantIdentity = (
  actorId: string,
  request: GrantConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: sha256(
    JSON.stringify({
      ...grantBinding(
        actorId,
        request.parameters,
        request.parameters.expectedRevision,
      ),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});

/** An account in a pool of the scope stays granted until the pool drops it. */
const requireNotPooled = (
  context: ConnectionStoreContext,
  parameters: GrantInput,
): void => {
  const pooled = context.database
    .prepare(
      `SELECT 1 FROM connection_pool_members AS member
       JOIN connection_pools AS pool ON pool.pool_id = member.pool_id
       WHERE pool.scope_kind = ? AND pool.scope_id = ? AND member.connection_id = ?`,
    )
    .get(parameters.scope.kind, parameters.scope.id, parameters.connectionId);
  if (pooled !== undefined)
    throw accessConflict(
      "The account is in the pool of that scope; remove it from the pool before revoking its grant.",
    );
};

const notGranted = () =>
  accessConflict("The account is not granted to that scope.");

const firstGrant = (
  context: ConnectionStoreContext,
  parameters: GrantInput,
): ConnectionGrant => {
  const { connectionId, granted, scope } = parameters;
  if (!granted) throw notGranted();
  return connectionGrantSchema.parse({
    connectionId,
    createdAt: context.now,
    grantId: grantIdFor(connectionId, scope),
    revision: "1",
    schemaVersion: CONNECTION_SCHEMA_VERSION,
    scope,
    state: "active",
    updatedAt: context.now,
  });
};

/** Grant, revoke and grant again alternate; a request for the state the grant has conflicts. */
const nextGrant = (
  context: ConnectionStoreContext,
  parameters: GrantInput,
  current: ConnectionGrant | undefined,
): ConnectionGrant => {
  if (current === undefined) return firstGrant(context, parameters);
  const { granted } = parameters;
  if ((current.state === "active") === granted)
    throw granted
      ? accessConflict("The account is already granted to that scope.")
      : notGranted();
  if (context.now < current.updatedAt)
    throw accessConflict("The grant changed after this moment.");
  if (!granted) requireNotPooled(context, parameters);
  return connectionGrantSchema.parse({
    ...current,
    revision: advanceSignedSqliteInteger(BigInt(current.revision)).toString(),
    state: granted ? "active" : "revoked",
    updatedAt: context.now,
  });
};

/** Fails when the connection does not exist; the Connection store owns that lookup. */
export type RequireConnection = (
  database: DatabaseSync,
  connectionId: string,
) => unknown;

export const previewGrant = (
  context: ConnectionStoreContext,
  request: GrantPreviewRequest,
  requireConnection: RequireConnection,
): ConnectionGrantSetPreviewResult =>
  inImmediateTransaction(context.database, () => {
    const { parameters } = request;
    requireExistingScope(context.database, parameters.scope);
    requireConnection(context.database, parameters.connectionId);
    const current = findGrant(
      context.database,
      parameters.connectionId,
      parameters.scope,
    );
    nextGrant(context, parameters, current);
    const expectedRevision = current?.revision ?? "0";
    const value = connectionGrantSetPreviewResultSchema.parse({
      ...parameters,
      ...issued(context),
      expectedRevision,
      inputDigest: digestOf(
        grantBinding(context.actorId, parameters, expectedRevision),
      ),
      method: "connection.grant.set.preview",
      ...(current === undefined ? {} : { current }),
    });
    return retainPreview(context.database, value);
  });

const requireGrantProof = (
  context: ConnectionStoreContext,
  request: GrantConfirmRequest,
): void => {
  const { parameters } = request;
  const preview = readPreview(context.database, parameters.proof);
  if (
    preview.method !== "connection.grant.set.preview" ||
    preview.actorId !== context.actorId ||
    preview.commandId !== parameters.commandId ||
    preview.expectedRevision !== parameters.expectedRevision ||
    preview.inputDigest !== parameters.inputDigest ||
    preview.inputDigest !==
      digestOf(
        grantBinding(context.actorId, parameters, parameters.expectedRevision),
      ) ||
    !withinWindow(context.now, preview)
  )
    throw staleProof();
};

const grantCommand = (
  context: ConnectionStoreContext,
  request: GrantConfirmRequest,
  grant: ConnectionGrant,
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...grantIdentity(context.actorId, request),
  aggregateId: grant.grantId,
  aggregateType: GRANT_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    connectionId: grant.connectionId,
    grantId: grant.grantId,
    scope: grant.scope,
    state: grant.state,
  }),
  eventType: "connection.grant.changed",
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    expectedRevision: request.parameters.expectedRevision,
    grant,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
  }),
  targetId: grant.grantId,
  targetType: GRANT_AGGREGATE_TYPE,
});

/** One transaction checks the proof, compares-and-sets the grant, and records its receipt. */
export const commitGrant = (
  context: ConnectionStoreContext,
  request: GrantConfirmRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    const { parameters } = request;
    requireGrantProof(context, request);
    requireExistingScope(context.database, parameters.scope);
    const current = findGrant(
      context.database,
      parameters.connectionId,
      parameters.scope,
    );
    if ((current?.revision ?? "0") !== parameters.expectedRevision)
      throw accessConflict(
        "The grant changed since the preview; preview the change again.",
      );
    const grant = nextGrant(context, parameters, current);
    if (current === undefined) insertGrant(context.database, grant);
    else updateGrant(context.database, grant, parameters.expectedRevision);
    consumePreview(context.database, parameters.proof);
    return commitCommandInCurrentTransaction(
      context.database,
      grantCommand(context, request, grant),
      context.now,
    );
  });
