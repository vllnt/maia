import {
  type Hold,
  HOLD_SCHEMA_VERSION,
  type HoldPlacePreviewResult,
  type HoldReleasePreviewResult,
  holdSchema,
  type HoldSession,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import {
  commitCommandInCurrentTransaction,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../storage/journal/sqlite-integer.js";

import {
  consumePreview,
  digestOf,
  hash,
  holdConflict,
  type HoldStoreContext,
  inImmediateTransaction,
  placeBinding,
  type PlaceConfirmRequest,
  readPreview,
  releaseBinding,
  type ReleaseConfirmRequest,
  runningSessions,
} from "./preview.js";
import {
  canonicalTargets,
  HOLD_AGGREGATE_TYPE,
  insertHold,
  readHold,
  releaseHoldRow,
  requireExistingTargets,
} from "./record.js";

const staleProof = () =>
  holdConflict("The hold confirmation no longer matches its preview.");

const withinWindow = (
  context: HoldStoreContext,
  preview: { readonly expiresAt: string; readonly issuedAt: string },
): boolean =>
  context.now >= preview.issuedAt && context.now < preview.expiresAt;

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
export const placeIdentity = (
  actorId: string,
  request: PlaceConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      actorId,
      commandId: request.parameters.commandId,
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
      reason: request.parameters.reason,
      running: request.parameters.running,
      targets: canonicalTargets(request.parameters.targets),
    }),
  ),
});

export const releaseIdentity = (
  actorId: string,
  request: ReleaseConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      ...releaseBinding(actorId, request.parameters),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});

const requirePlaceProof = (
  context: HoldStoreContext,
  request: PlaceConfirmRequest,
): HoldPlacePreviewResult => {
  const preview = readPreview(context, request.parameters.proof);
  if (
    preview.method !== "hold.place.preview" ||
    preview.actorId !== context.actorId ||
    preview.commandId !== request.parameters.commandId ||
    preview.inputDigest !== request.parameters.inputDigest ||
    preview.inputDigest !==
      digestOf(placeBinding(context.actorId, request.parameters, preview)) ||
    !withinWindow(context, preview)
  )
    throw staleProof();
  return preview;
};

/** `stop` may stop fewer Sessions than previewed, never one the preview hid. */
const requirePreviewedSessions = (
  previewed: readonly HoldSession[],
  current: readonly HoldSession[],
): void => {
  const shown = new Set(previewed.map((session) => session.sessionId));
  if (current.some((session) => !shown.has(session.sessionId)))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A Session started on the targets after the preview; preview the hold again.",
      true,
    );
};

const placedHold = (
  context: HoldStoreContext,
  preview: HoldPlacePreviewResult,
): Hold =>
  holdSchema.parse({
    createdAt: context.now,
    id: preview.holdId,
    reason: preview.reason,
    revision: "1",
    running: preview.running,
    schemaVersion: HOLD_SCHEMA_VERSION,
    state: "active",
    targets: preview.targets,
    updatedAt: context.now,
  });

const placeCommand = (
  context: HoldStoreContext,
  request: PlaceConfirmRequest,
  placed: {
    readonly hold: Hold;
    readonly stoppedSessionIds: readonly string[];
  },
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...placeIdentity(context.actorId, request),
  aggregateId: placed.hold.id,
  aggregateType: HOLD_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    holdId: placed.hold.id,
    running: placed.hold.running,
    stoppedSessionIds: placed.stoppedSessionIds,
    targets: placed.hold.targets,
  }),
  eventType: "hold.placed",
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    hold: placed.hold,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
    stoppedSessionIds: placed.stoppedSessionIds,
  }),
  targetId: placed.hold.id,
  targetType: HOLD_AGGREGATE_TYPE,
});

/**
 * One transaction places the hold, records its receipt and event, and stops
 * the previewed Sessions still running; the stop events cite the hold's command.
 */
export const commitPlace = (
  context: HoldStoreContext,
  request: PlaceConfirmRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    const preview = requirePlaceProof(context, request);
    requireExistingTargets(context.database, preview.targets);
    const current =
      preview.running === "stop"
        ? runningSessions(context, preview.targets)
        : [];
    requirePreviewedSessions(preview.sessions, current);
    const hold = placedHold(context, preview);
    const stoppedSessionIds = current.map((session) => session.sessionId);
    insertHold(context.database, hold);
    consumePreview(context.database, request.parameters.proof);
    const result = commitCommandInCurrentTransaction(
      context.database,
      placeCommand(context, request, { hold, stoppedSessionIds }),
      context.now,
    );
    stoppedSessionIds.forEach((sessionId) => {
      context.fence.stop(
        context.database,
        { commandId: request.parameters.commandId, holdId: hold.id, sessionId },
        context.now,
      );
    });
    return result;
  });

const requireReleaseProof = (
  context: HoldStoreContext,
  request: ReleaseConfirmRequest,
): HoldReleasePreviewResult => {
  const preview = readPreview(context, request.parameters.proof);
  if (
    preview.method !== "hold.release.preview" ||
    preview.actorId !== context.actorId ||
    preview.commandId !== request.parameters.commandId ||
    preview.holdId !== request.parameters.holdId ||
    preview.expectedRevision !== request.parameters.expectedRevision ||
    preview.inputDigest !== request.parameters.inputDigest ||
    preview.inputDigest !==
      digestOf(releaseBinding(context.actorId, request.parameters)) ||
    !withinWindow(context, preview)
  )
    throw staleProof();
  return preview;
};

const releasedHold = (context: HoldStoreContext, current: Hold): Hold => {
  if (current.state !== "active" || context.now < current.updatedAt)
    throw holdConflict("The hold is not active at that revision.");
  return holdSchema.parse({
    ...current,
    revision: advanceSignedSqliteInteger(BigInt(current.revision)).toString(),
    state: "released",
    updatedAt: context.now,
  });
};

const releaseCommand = (
  context: HoldStoreContext,
  request: ReleaseConfirmRequest,
  hold: Hold,
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...releaseIdentity(context.actorId, request),
  aggregateId: hold.id,
  aggregateType: HOLD_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({ holdId: hold.id, targets: hold.targets }),
  eventType: "hold.released",
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    expectedRevision: request.parameters.expectedRevision,
    hold,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
  }),
  targetId: hold.id,
  targetType: HOLD_AGGREGATE_TYPE,
});

/** Release keeps the hold as evidence; Sessions a hold stopped stay stopped. */
export const commitRelease = (
  context: HoldStoreContext,
  request: ReleaseConfirmRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    requireReleaseProof(context, request);
    const hold = releasedHold(
      context,
      readHold(context.database, request.parameters.holdId),
    );
    releaseHoldRow(context.database, hold, request.parameters.expectedRevision);
    consumePreview(context.database, request.parameters.proof);
    return commitCommandInCurrentTransaction(
      context.database,
      releaseCommand(context, request, hold),
      context.now,
    );
  });
