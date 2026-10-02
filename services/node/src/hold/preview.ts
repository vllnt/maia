import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type HoldPlacePreviewResult,
  type HoldReleasePreviewResult,
  type HoldSession,
  type HoldTarget,
  MAX_HOLD_SESSIONS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { type HoldRequest, parseHoldResult } from "./contract.js";
import {
  canonicalTargets,
  readHold,
  requireExistingTargets,
} from "./record.js";

/** Session storage the composition root lends to holds; holds never import it. */
export type HoldSessionFence = {
  /** Sessions in a running state on any target, oldest first, at most `limit`. */
  readonly list: (
    database: DatabaseSync,
    targets: readonly HoldTarget[],
    limit: number,
  ) => readonly HoldSession[];
  /** Stops one Session inside the hold's open transaction. */
  readonly stop: (
    database: DatabaseSync,
    input: {
      readonly commandId: string;
      readonly holdId: string;
      readonly sessionId: string;
    },
    recordedAt: string,
  ) => void;
};

export type HoldStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly fence: HoldSessionFence;
  readonly now: string;
};

export type PlacePreviewRequest = Extract<
  HoldRequest,
  { method: "hold.place.preview" }
>;
export type PlaceConfirmRequest = Extract<
  HoldRequest,
  { method: "hold.place.confirm" }
>;
export type ReleasePreviewRequest = Extract<
  HoldRequest,
  { method: "hold.release.preview" }
>;
export type ReleaseConfirmRequest = Extract<
  HoldRequest,
  { method: "hold.release.confirm" }
>;
type PlaceInput = (PlaceConfirmRequest | PlacePreviewRequest)["parameters"];
type ReleaseInput = (
  ReleaseConfirmRequest | ReleasePreviewRequest
)["parameters"];

/** Matches the existing short-lived container and voice confirmation proofs. */
const previewTtlMs = 30_000;
const maximumPreviews = 256;

export const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const holdConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

/** The running Sessions on the targets now; more than the bound fails closed. */
export const runningSessions = (
  context: HoldStoreContext,
  targets: readonly HoldTarget[],
): readonly HoldSession[] => {
  const sessions = context.fence.list(
    context.database,
    targets,
    MAX_HOLD_SESSIONS + 1,
  );
  if (sessions.length > MAX_HOLD_SESSIONS)
    throw holdConflict(
      "More Sessions run on these targets than one hold can stop; name fewer targets.",
    );
  return sessions;
};

/** The exact intent a place confirmation must repeat; `stop` binds its Sessions. */
export const placeBinding = (
  actorId: string,
  parameters: PlaceInput,
  bound: {
    readonly holdId: string;
    readonly sessions: readonly HoldSession[];
  },
) => ({
  actorId,
  commandId: parameters.commandId,
  holdId: bound.holdId,
  method: "hold.place.confirm",
  reason: parameters.reason,
  running: parameters.running,
  stopSessionIds:
    parameters.running === "stop"
      ? bound.sessions.map((session) => session.sessionId).toSorted()
      : [],
  targets: canonicalTargets(parameters.targets),
});

export const releaseBinding = (actorId: string, parameters: ReleaseInput) => ({
  actorId,
  commandId: parameters.commandId,
  expectedRevision: parameters.expectedRevision,
  holdId: parameters.holdId,
  method: "hold.release.confirm",
});

export const digestOf = (binding: unknown): string =>
  `sha256:${hash(JSON.stringify(binding))}`;

const issued = (context: HoldStoreContext) => ({
  actorId: context.actorId,
  expiresAt: new Date(Date.parse(context.now) + previewTtlMs).toISOString(),
  issuedAt: context.now,
  proof: randomBytes(32).toString("base64url"),
});

const makePlacePreview = (
  context: HoldStoreContext,
  request: PlacePreviewRequest,
): HoldPlacePreviewResult => {
  const targets = canonicalTargets(request.parameters.targets);
  requireExistingTargets(context.database, targets);
  const holdId = `hold_${randomUUID().replaceAll("-", "")}`;
  const sessions = runningSessions(context, targets);
  const value = parseHoldResult({
    ...request.parameters,
    ...issued(context),
    holdId,
    inputDigest: digestOf(
      placeBinding(context.actorId, request.parameters, { holdId, sessions }),
    ),
    method: "hold.place.preview",
    sessions,
    targets,
  });
  if (value.method !== "hold.place.preview")
    throw holdConflict("The hold preview is invalid.");
  return value;
};

const makeReleasePreview = (
  context: HoldStoreContext,
  request: ReleasePreviewRequest,
): HoldReleasePreviewResult => {
  const hold = readHold(context.database, request.parameters.holdId);
  if (
    hold.state !== "active" ||
    hold.revision !== request.parameters.expectedRevision
  )
    throw holdConflict("The hold is not active at that revision.");
  const value = parseHoldResult({
    ...request.parameters,
    ...issued(context),
    inputDigest: digestOf(releaseBinding(context.actorId, request.parameters)),
    method: "hold.release.preview",
    targets: hold.targets,
  });
  if (value.method !== "hold.release.preview")
    throw holdConflict("The hold preview is invalid.");
  return value;
};

/** Expired previews go first; the bound covers every actor's open previews. */
const retainPreview = (
  database: DatabaseSync,
  value: HoldPlacePreviewResult | HoldReleasePreviewResult,
): void => {
  database
    .prepare("DELETE FROM hold_previews WHERE expires_at <= ?")
    .run(value.issuedAt);
  if (
    database.prepare("SELECT 1 FROM hold_previews LIMIT ?").all(maximumPreviews)
      .length >= maximumPreviews ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(value.commandId) !== undefined
  )
    throw holdConflict("The hold command or preview capacity is exhausted.");
  const { proof, ...stored } = value;
  database
    .prepare(
      "INSERT INTO hold_previews(proof_digest, preview_json, expires_at) VALUES (?, ?, ?)",
    )
    .run(hash(proof), JSON.stringify(stored), value.expiresAt);
};

export const inImmediateTransaction = <TValue>(
  database: DatabaseSync,
  body: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = body();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const previewHold = (
  context: HoldStoreContext,
  request: PlacePreviewRequest | ReleasePreviewRequest,
): HoldPlacePreviewResult | HoldReleasePreviewResult =>
  inImmediateTransaction(context.database, () => {
    const value =
      request.method === "hold.place.preview"
        ? makePlacePreview(context, request)
        : makeReleasePreview(context, request);
    retainPreview(context.database, value);
    return value;
  });

/** Reads the stored preview a proof names; an unknown or reused proof fails closed. */
export const readPreview = (
  context: HoldStoreContext,
  proof: string,
): HoldPlacePreviewResult | HoldReleasePreviewResult => {
  const row = context.database
    .prepare(
      "SELECT preview_json AS previewJson FROM hold_previews WHERE proof_digest = ?",
    )
    .get(hash(proof));
  if (row === undefined)
    throw holdConflict("The hold confirmation no longer matches its preview.");
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  const stored = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Unknown),
  )(JSON.parse(previewJson));
  const value = parseHoldResult({ ...stored, proof });
  if (
    value.method !== "hold.place.preview" &&
    value.method !== "hold.release.preview"
  )
    throw holdConflict("The hold preview is invalid.");
  return value;
};

export const consumePreview = (database: DatabaseSync, proof: string): void => {
  if (
    database
      .prepare("DELETE FROM hold_previews WHERE proof_digest = ?")
      .run(hash(proof))
      .changes.toString() !== "1"
  )
    throw holdConflict("The hold confirmation no longer matches its preview.");
};
