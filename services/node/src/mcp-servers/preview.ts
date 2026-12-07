import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_MCP_SERVERS,
  type McpServerChange,
  type McpServerRecord,
  type McpServersChangePreviewResult,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { type McpServersRequest, parseMcpServersResult } from "./contract.js";
import { countActiveServers, readServer } from "./record.js";

/**
 * `proofKey` keys the proofs; the Node makes it once and never stores it.
 * Call `sampleNow` once a write holds the SQLite lock, never while it waits.
 */
export type McpServersStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly proofKey: Uint8Array;
  readonly sampleNow: () => string;
};

export type McpServersWriteContext = Omit<
  McpServersStoreContext,
  "sampleNow"
> & { readonly now: string };

export type ChangePreviewRequest = Extract<
  McpServersRequest,
  { method: "mcp.servers.change.preview" }
>;
export type ChangeConfirmRequest = Extract<
  McpServersRequest,
  { method: "mcp.servers.change.confirm" }
>;

const previewTtlMs = 30_000;
const maximumPreviews = 64;

export const mcpServersConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const staleProof = () =>
  mcpServersConflict(
    "The MCP server confirmation no longer matches its preview.",
  );

/** The exact intent a confirmation repeats: the change, the actor and the command. */
export const digestOf = (
  actorId: string,
  input: { readonly change: McpServerChange; readonly commandId: string },
): string =>
  `sha256:${hash(
    canonicalJson({
      actorId,
      change: input.change,
      commandId: input.commandId,
      method: "mcp.servers.change.confirm",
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
 * An add needs a free name and room; a remove needs the active server at the
 * revision the change names. Confirm checks this again under the same lock.
 */
export const requireApplicable = (
  database: DatabaseSync,
  change: McpServerChange,
): McpServerRecord | undefined => {
  if (change.kind === "add") {
    if (readServer(database, change.server.name)?.state === "active")
      throw mcpServersConflict("An MCP server already uses that name.");
    if (countActiveServers(database) >= MAX_MCP_SERVERS)
      throw mcpServersConflict(
        "The Node holds the most MCP servers it allows.",
      );
    return undefined;
  }
  const current = readServer(database, change.name);
  if (
    current?.state !== "active" ||
    current.revision !== change.expectedRevision
  )
    throw mcpServersConflict("The MCP server is not active at that revision.");
  return current;
};

const openPreviewRowSchema = Schema.Struct({
  previewJson: Schema.fromJsonString(
    Schema.Struct({
      change: Schema.Unknown,
      expiresAt: Schema.String,
      issuedAt: Schema.String,
    }),
  ),
});

type OpenPreview = (typeof openPreviewRowSchema.Type)["previewJson"];

const openPreview = (
  write: McpServersWriteContext,
  commandId: string,
): OpenPreview | undefined => {
  const row = write.database
    .prepare(
      "SELECT preview_json AS previewJson FROM mcp_server_previews WHERE actor_id = ? AND command_id = ?",
    )
    .get(write.actorId, commandId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(openPreviewRowSchema)(row).previewJson;
};

const requireRoom = (
  database: DatabaseSync,
  input: { readonly commandId: string; readonly isRetry: boolean },
): void => {
  if (
    (!input.isRetry &&
      database
        .prepare("SELECT 1 FROM mcp_server_previews LIMIT ?")
        .all(maximumPreviews).length >= maximumPreviews) ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(input.commandId) !== undefined
  )
    throw mcpServersConflict(
      "The MCP server command or preview capacity is exhausted.",
    );
};

const retainPreview = (
  database: DatabaseSync,
  value: McpServersChangePreviewResult,
): void => {
  const { proof, ...stored } = value;
  database
    .prepare(
      `INSERT INTO mcp_server_previews(actor_id, command_id, proof_digest, preview_json, expires_at)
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
  context: McpServersStoreContext,
  body: (write: McpServersWriteContext) => TValue,
): TValue => {
  const { sampleNow, ...fixed } = context;
  return inImmediateTransaction(fixed.database, () =>
    body({ ...fixed, now: sampleNow() }),
  );
};

const asPreview = (value: unknown): McpServersChangePreviewResult => {
  const parsed = parseMcpServersResult(value);
  if (parsed.method !== "mcp.servers.change.preview")
    throw mcpServersConflict("The MCP server preview is invalid.");
  return parsed;
};

/** A preview of `change`, inside the window an open preview of the same command already holds. */
const makePreview = (
  write: McpServersWriteContext,
  request: ChangePreviewRequest,
  open: OpenPreview | undefined,
): McpServersChangePreviewResult => {
  const { change, commandId } = request.parameters;
  const current = requireApplicable(write.database, change);
  const inputDigest = digestOf(write.actorId, { change, commandId });
  const expiresAt =
    open?.expiresAt ??
    new Date(Date.parse(write.now) + previewTtlMs).toISOString();
  return asPreview({
    actorId: write.actorId,
    change,
    commandId,
    ...(current === undefined ? {} : { current }),
    expiresAt,
    inputDigest,
    issuedAt: open?.issuedAt ?? write.now,
    method: "mcp.servers.change.preview",
    proof: proofFor(write.proofKey, { expiresAt, inputDigest }),
  });
};

/**
 * One actor and command fix one preview. The same change gets the same reply
 * until the preview expires; a different change under that command ID fails.
 */
export const previewChange = (
  context: McpServersStoreContext,
  request: ChangePreviewRequest,
): McpServersChangePreviewResult =>
  inWriteTransaction(context, (write) => {
    const { change, commandId } = request.parameters;
    write.database
      .prepare("DELETE FROM mcp_server_previews WHERE expires_at <= ?")
      .run(write.now);
    const open = openPreview(write, commandId);
    if (
      open !== undefined &&
      canonicalJson(open.change) !== canonicalJson(change)
    )
      throw mcpServersConflict(
        "The command ID was already used for a different MCP server change.",
      );
    requireRoom(write.database, { commandId, isRetry: open !== undefined });
    const value = makePreview(write, request, open);
    retainPreview(write.database, value);
    return value;
  });

/** Reads the stored preview a proof names, then deletes it; an unknown or reused proof fails closed. */
export const takePreview = (
  database: DatabaseSync,
  proof: string,
): McpServersChangePreviewResult => {
  const row = database
    .prepare(
      "SELECT preview_json AS previewJson FROM mcp_server_previews WHERE proof_digest = ?",
    )
    .get(hash(proof));
  if (row === undefined) throw staleProof();
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  database
    .prepare("DELETE FROM mcp_server_previews WHERE proof_digest = ?")
    .run(hash(proof));
  return asPreview({ ...decodeJsonObject(previewJson), proof });
};
