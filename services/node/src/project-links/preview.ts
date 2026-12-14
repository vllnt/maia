import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_PROJECT_LINKS,
  type ProjectLinkChange,
  type ProjectLinkRecord,
  type ProjectLinksChangePreviewResult,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  type StoreConnection,
  storeConnection,
} from "../storage/transaction/index.js";

import {
  parseProjectLinksResult,
  type ProjectLinksRequest,
} from "./contract.js";
import {
  countActiveLinks,
  type ProjectLinkRows,
  type ProjectLinkScope,
  readLink,
  readLinkForTarget,
  registeredContainerOf,
} from "./record.js";

/**
 * `proofKey` keys the proofs; the Node makes it once and never stores it.
 * Call `sampleNow` once a write holds the SQLite lock, never while it waits.
 */
export type ProjectLinksStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  /** A fresh `link_<32 hex>` ID for a target the Project never linked. */
  readonly mintLinkId: () => string;
  readonly proofKey: Uint8Array;
  readonly sampleNow: () => string;
};

/** A context inside one write transaction; its rows go through the store port. */
export type ProjectLinksWriteContext = Omit<
  ProjectLinksStoreContext,
  "sampleNow"
> & { readonly now: string; readonly store: StoreConnection };

export type ChangePreviewRequest = Extract<
  ProjectLinksRequest,
  { method: "project.links.change.preview" }
>;
export type ChangeConfirmRequest = Extract<
  ProjectLinksRequest,
  { method: "project.links.change.confirm" }
>;
type ChangeInput = ProjectLinkScope & {
  readonly change: ProjectLinkChange;
  readonly commandId: string;
};

const previewTtlMs = 30_000;
const maximumPreviews = 64;

export const projectLinksConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const staleProof = () =>
  projectLinksConflict(
    "The Project link confirmation no longer matches its preview.",
  );

/** The exact intent a confirmation repeats: the scope, the change, the actor and the command. */
export const digestOf = (actorId: string, input: ChangeInput): string =>
  `sha256:${hash(
    canonicalJson({
      actorId,
      change: input.change,
      commandId: input.commandId,
      containerId: input.containerId,
      method: "project.links.change.confirm",
      projectId: input.projectId,
    }),
  )}`;

const proofFor = (
  key: Uint8Array,
  input: { readonly expiresAt: string; readonly inputDigest: string },
): string =>
  createHmac("sha256", key)
    .update(`${input.inputDigest}\n${input.expiresAt}`)
    .digest("base64url");

/**
 * A Project this Node holds must be in the Workspace the request names. A
 * Project on another Node has no row here, so its ID's form is all this
 * Node checks; the row then grants nothing beyond what the caller holds.
 */
const requireScope = (store: ProjectLinkRows, scope: ProjectLinkScope) => {
  const container = registeredContainerOf(store, scope.projectId);
  if (container !== undefined && container !== scope.containerId)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "This Node files the Project under another Workspace.",
    );
};

/**
 * A link needs a target the Project does not link yet and room; an unlink
 * needs the active link at the revision the change names, in the same
 * Project. Confirm checks this again under the same lock.
 */
export const requireApplicable = (
  store: ProjectLinkRows,
  input: ProjectLinkScope & { readonly change: ProjectLinkChange },
): ProjectLinkRecord | undefined => {
  requireScope(store, input);
  const { change } = input;
  if (change.kind === "link") {
    if (readLinkForTarget(store, input, change.target)?.state === "active")
      throw projectLinksConflict("The Project already links that target.");
    if (countActiveLinks(store, input) >= MAX_PROJECT_LINKS)
      throw projectLinksConflict(
        "The Project holds the most links this Node allows.",
      );
    return undefined;
  }
  const current = readLink(store, input, change.linkId);
  if (
    current?.state !== "active" ||
    current.revision !== change.expectedRevision
  )
    throw projectLinksConflict(
      "The Project link is not active at that revision.",
    );
  return current;
};

const openPreviewRowSchema = Schema.Struct({
  previewJson: Schema.fromJsonString(
    Schema.Struct({
      change: Schema.Unknown,
      containerId: Schema.String,
      expiresAt: Schema.String,
      issuedAt: Schema.String,
      projectId: Schema.String,
    }),
  ),
});

type OpenPreview = (typeof openPreviewRowSchema.Type)["previewJson"];

const openPreview = (
  write: ProjectLinksWriteContext,
  commandId: string,
): OpenPreview | undefined => {
  const row = write.store
    .prepare(
      "SELECT preview_json AS previewJson FROM project_link_previews WHERE actor_id = ? AND command_id = ?",
    )
    .get(write.actorId, commandId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(openPreviewRowSchema)(row).previewJson;
};

const requireRoom = (
  store: ProjectLinkRows,
  input: { readonly commandId: string; readonly isRetry: boolean },
): void => {
  if (
    (!input.isRetry &&
      store
        .prepare("SELECT 1 FROM project_link_previews LIMIT ?")
        .all(maximumPreviews).length >= maximumPreviews) ||
    store
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(input.commandId) !== undefined
  )
    throw projectLinksConflict(
      "The Project link command or preview capacity is exhausted.",
    );
};

const retainPreview = (
  store: ProjectLinkRows,
  value: ProjectLinksChangePreviewResult,
): void => {
  const { proof, ...stored } = value;
  store
    .prepare(
      `INSERT INTO project_link_previews(actor_id, command_id, proof_digest, preview_json, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(actor_id, command_id) DO UPDATE SET
         proof_digest = excluded.proof_digest,
         preview_json = excluded.preview_json,
         expires_at = excluded.expires_at`,
    )
    .run(
      value.actorId,
      value.commandId,
      hash(proof),
      JSON.stringify(stored),
      value.expiresAt,
    );
};

/** Samples the clock once the write lock exists, so the time never predates the lock. */
export const inWriteTransaction = <TValue>(
  context: ProjectLinksStoreContext,
  body: (write: ProjectLinksWriteContext) => TValue,
): TValue => {
  const { sampleNow, ...fixed } = context;
  const store = storeConnection(fixed.database);
  return store.inImmediateTransaction(() =>
    body({ ...fixed, now: sampleNow(), store }),
  );
};

const asPreview = (value: unknown): ProjectLinksChangePreviewResult => {
  const parsed = parseProjectLinksResult(value);
  if (parsed.method !== "project.links.change.preview")
    throw projectLinksConflict("The Project link preview is invalid.");
  return parsed;
};

/** A preview of the change, inside the window an open preview of the same command already holds. */
const makePreview = (
  write: ProjectLinksWriteContext,
  input: ChangeInput,
  open: OpenPreview | undefined,
): ProjectLinksChangePreviewResult => {
  const current = requireApplicable(write.store, input);
  const inputDigest = digestOf(write.actorId, input);
  const expiresAt =
    open?.expiresAt ??
    new Date(Date.parse(write.now) + previewTtlMs).toISOString();
  return asPreview({
    ...input,
    actorId: write.actorId,
    ...(current === undefined ? {} : { current }),
    expiresAt,
    inputDigest,
    issuedAt: open?.issuedAt ?? write.now,
    method: "project.links.change.preview",
    proof: proofFor(write.proofKey, { expiresAt, inputDigest }),
  });
};

const sameIntent = (open: OpenPreview, input: ChangeInput): boolean =>
  canonicalJson({
    change: open.change,
    containerId: open.containerId,
    projectId: open.projectId,
  }) ===
  canonicalJson({
    change: input.change,
    containerId: input.containerId,
    projectId: input.projectId,
  });

/**
 * One actor and command fix one preview. The same change gets the same reply
 * until the preview expires; a different change under that command ID fails.
 */
export const previewChange = (
  context: ProjectLinksStoreContext,
  request: ChangePreviewRequest,
): ProjectLinksChangePreviewResult =>
  inWriteTransaction(context, (write) => {
    const input = request.parameters;
    write.store
      .prepare("DELETE FROM project_link_previews WHERE expires_at <= ?")
      .run(write.now);
    const open = openPreview(write, input.commandId);
    if (open !== undefined && !sameIntent(open, input))
      throw projectLinksConflict(
        "The command ID was already used for a different Project link change.",
      );
    requireRoom(write.store, {
      commandId: input.commandId,
      isRetry: open !== undefined,
    });
    const value = makePreview(write, input, open);
    retainPreview(write.store, value);
    return value;
  });

/** Reads the stored preview a proof names, then deletes it; an unknown or reused proof fails closed. */
export const takePreview = (
  store: ProjectLinkRows,
  proof: string,
): ProjectLinksChangePreviewResult => {
  const row = store
    .prepare(
      "SELECT preview_json AS previewJson FROM project_link_previews WHERE proof_digest = ?",
    )
    .get(hash(proof));
  if (row === undefined) throw staleProof();
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  store
    .prepare("DELETE FROM project_link_previews WHERE proof_digest = ?")
    .run(hash(proof));
  return asPreview({ ...decodeJsonObject(previewJson), proof });
};
