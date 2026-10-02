import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { type Container, containerSchema } from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/sqlite-integer.js";
import {
  type ContainerRequest,
  type ContainerResult,
  parseContainerRequest,
  parseContainerResult,
} from "../container-contract.js";

export type ContainerStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
};
type PreviewRequest = Extract<
  ContainerRequest,
  { method: "container.create.preview" | "container.rename.preview" }
>;
type ConfirmRequest = Extract<
  ContainerRequest,
  { method: "container.create.confirm" | "container.rename.confirm" }
>;
type ReadRequest = Extract<
  ContainerRequest,
  { method: "container.list" | "container.show" }
>;
const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex");
const conflict = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The container command or confirmation no longer matches its authority.",
  );
// Match the existing short-lived voice confirmation proof lifetime.
const previewTtlMs = 30_000;
const maximumPreviews = 256;
const select = `SELECT container_id AS id, name, revision, created_at AS createdAt,
  updated_at AS updatedAt, sequence FROM containers`;
const statement = (database: DatabaseSync, sql: string) => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};
const rowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  name: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  updatedAt: Schema.String,
});
const decodeRow = Schema.decodeUnknownSync(rowSchema);
const fromRow = (row: unknown): Container => {
  const { revision, sequence: _sequence, ...value } = decodeRow(row);
  return containerSchema.parse({
    ...value,
    revision: revision.toString(),
    schemaVersion: "maia.container/v1",
  });
};
export const readContainer = (
  database: DatabaseSync,
  id: string,
): Container => {
  const row = statement(database, `${select} WHERE container_id = ?`).get(id);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The container was not found.",
    );
  return fromRow(row);
};
export const insertContainer = (
  database: DatabaseSync,
  container: Container,
): void => {
  const value = containerSchema.parse(container);
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      value.id,
      value.name,
      BigInt(value.revision),
      value.createdAt,
      value.updatedAt,
    );
};
const binding = (
  actorId: string,
  request: ConfirmRequest | PreviewRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method.replace(".preview", ".confirm"),
  name: request.parameters.name,
  ...("containerId" in request.parameters
    ? {
        containerId: request.parameters.containerId,
        expectedRevision: request.parameters.expectedRevision,
      }
    : {}),
});
const inputDigest = (
  actorId: string,
  request: ConfirmRequest | PreviewRequest,
): string => `sha256:${hash(JSON.stringify(binding(actorId, request)))}`;
const previewRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  containerId: Schema.String,
  expectedRevision: Schema.BigInt,
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  issuedAt: Schema.String,
  method: Schema.String,
  name: Schema.String,
});
type PreviewRow = typeof previewRowSchema.Type;
const decodePreview = Schema.decodeUnknownSync(previewRowSchema);
const previewSelect = `SELECT actor_id AS actorId, command_id AS commandId, method,
  container_id AS containerId, expected_revision AS expectedRevision, name,
  input_digest AS inputDigest, issued_at AS issuedAt, expires_at AS expiresAt
  FROM container_previews WHERE proof_digest = ?`;

const makePreview = (
  context: ContainerStoreContext,
  request: PreviewRequest,
) => {
  const { actorId, database, now } = context;
  const containerId =
    request.method === "container.rename.preview"
      ? request.parameters.containerId
      : `container_${randomUUID().replaceAll("-", "")}`;
  const expectedRevision =
    request.method === "container.rename.preview"
      ? request.parameters.expectedRevision
      : "0";
  if (
    request.method === "container.rename.preview" &&
    readContainer(database, containerId).revision !== expectedRevision
  )
    throw conflict();
  return {
    ...request.parameters,
    actorId,
    containerId,
    expiresAt: new Date(Date.parse(now) + previewTtlMs).toISOString(),
    inputDigest: inputDigest(actorId, request),
    issuedAt: now,
    method: request.method,
    proof: randomBytes(32).toString("base64url"),
    storedRevision: BigInt(expectedRevision),
  };
};
const requirePreviewCapacity = (
  database: DatabaseSync,
  value: ReturnType<typeof makePreview>,
): void => {
  database
    .prepare("DELETE FROM container_previews WHERE expires_at <= ?")
    .run(value.issuedAt);
  // The global cap includes every actor and bounds the private ledger.
  if (
    database
      .prepare("SELECT 1 FROM container_previews LIMIT ?")
      .all(maximumPreviews).length >= maximumPreviews
  )
    throw conflict();
  if (
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(value.commandId) !== undefined
  )
    throw conflict();
};
const insertPreview = (
  database: DatabaseSync,
  value: ReturnType<typeof makePreview>,
): void => {
  requirePreviewCapacity(database, value);
  database
    .prepare(
      `INSERT INTO container_previews(proof_digest, actor_id, command_id, method,
    container_id, expected_revision, name, input_digest, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      hash(value.proof),
      value.actorId,
      value.commandId,
      value.method.replace(".preview", ".confirm"),
      value.containerId,
      value.storedRevision,
      value.name,
      value.inputDigest,
      value.issuedAt,
      value.expiresAt,
    );
};
const preview = (
  context: ContainerStoreContext,
  request: PreviewRequest,
): ContainerResult => {
  const value = makePreview(context, request);
  const { storedRevision: _storedRevision, ...wire } = value;
  const result = parseContainerResult(wire);
  context.database.exec("BEGIN IMMEDIATE");
  try {
    insertPreview(context.database, value);
    context.database.exec("COMMIT");
  } catch (error) {
    context.database.exec("ROLLBACK");
    throw error;
  }
  return result;
};
const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): ContainerResult => {
  const payload = Schema.decodeUnknownSync(
    Schema.Struct({
      actorId: Schema.String,
      commandId: Schema.String,
      container: Schema.Unknown,
      expectedRevision: Schema.optional(Schema.String),
      inputDigest: Schema.String,
      method: Schema.String,
    }),
  )(JSON.parse(persisted.resultJson));
  return parseContainerResult({
    ...payload,
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });
};
const requireProof = (
  context: ContainerStoreContext,
  request: ConfirmRequest,
): PreviewRow => {
  const { actorId, database, now } = context;
  const row = statement(database, previewSelect).get(
    hash(request.parameters.proof),
  );
  if (row === undefined) throw conflict();
  const value = decodePreview(row);
  if (
    value.actorId !== actorId ||
    value.commandId !== request.parameters.commandId ||
    value.method !== request.method ||
    value.inputDigest !== inputDigest(actorId, request) ||
    value.inputDigest !== request.parameters.inputDigest ||
    value.name !== request.parameters.name ||
    now < value.issuedAt ||
    now >= value.expiresAt ||
    (request.method === "container.rename.confirm" &&
      (value.containerId !== request.parameters.containerId ||
        value.expectedRevision.toString() !==
          request.parameters.expectedRevision))
  )
    throw conflict();
  return value;
};
const commandIdentity = (actorId: string, request: ConfirmRequest) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  // Bind the proof privately. Exact replay survives expiry and proof consumption.
  requestDigest: hash(
    JSON.stringify({
      ...binding(actorId, request),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});
const makeConfirmedContainer = (
  context: ContainerStoreContext,
  request: ConfirmRequest,
  proof: PreviewRow,
): Container => {
  const previous =
    request.method === "container.rename.confirm"
      ? readContainer(context.database, proof.containerId)
      : undefined;
  return containerSchema.parse({
    createdAt: previous?.createdAt ?? context.now,
    id: proof.containerId,
    name: request.parameters.name,
    revision: advanceSignedSqliteInteger(proof.expectedRevision).toString(),
    schemaVersion: "maia.container/v1",
    updatedAt: context.now,
  });
};
const mutateContainer = (
  context: ContainerStoreContext,
  request: ConfirmRequest,
  container: Container,
): void => {
  const proof = requireProof(context, request);
  if (request.method === "container.create.confirm")
    insertContainer(context.database, container);
  else {
    const update = context.database
      .prepare(
        "UPDATE containers SET name = ?, revision = ?, updated_at = ? WHERE container_id = ? AND revision = ?",
      )
      .run(
        container.name,
        BigInt(container.revision),
        context.now,
        container.id,
        proof.expectedRevision,
      );
    if (update.changes !== 1) throw conflict();
  }
  context.database
    .prepare("DELETE FROM container_previews WHERE proof_digest = ?")
    .run(hash(request.parameters.proof));
};
const makeCommand = (
  context: ContainerStoreContext,
  request: ConfirmRequest,
  container: Container,
) => ({
  ...commandIdentity(context.actorId, request),
  aggregateId: container.id,
  aggregateType: "container",
  eventPayloadJson: JSON.stringify({ containerId: container.id }),
  eventType:
    request.method === "container.create.confirm"
      ? "container.created"
      : "container.renamed",
  expectedRevision: BigInt(container.revision) - 1n,
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    container,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
    ...(request.method === "container.rename.confirm"
      ? { expectedRevision: request.parameters.expectedRevision }
      : {}),
  }),
  targetId: container.id,
  targetType: "container",
});
const confirm = (
  context: ContainerStoreContext,
  request: ConfirmRequest,
): ContainerResult => {
  const existing = findPersistedCommand(
    context.database,
    commandIdentity(context.actorId, request),
  );
  if (existing !== undefined)
    return resultFromCommand(request.parameters.commandId, existing);
  const proof = requireProof(context, request);
  const container = makeConfirmedContainer(context, request, proof);
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: makeCommand(context, request, container),
    mutate: () => {
      mutateContainer(context, request, container);
    },
    recordedAt: context.now,
  });
  return resultFromCommand(request.parameters.commandId, persisted);
};

const snapshotSchema = Schema.Struct({
  count: Schema.BigInt,
  head: Schema.BigInt,
  revisions: Schema.BigInt,
});
const snapshot = (database: DatabaseSync, scope: string): string => {
  const row =
    scope === ""
      ? statement(
          database,
          "SELECT count(*) AS count, coalesce(max(sequence), 0) AS head, coalesce(sum(revision), 0) AS revisions FROM containers",
        ).get()
      : statement(
          database,
          "SELECT count(*) AS count, coalesce(max(sequence), 0) AS head, coalesce(sum(revision), 0) AS revisions FROM projects WHERE container_id = ?",
        ).get(scope);
  const value = Schema.decodeUnknownSync(snapshotSchema)(row);
  return [value.count, value.head, value.revisions].map(String).join(":");
};
const cursorSigner = (database: DatabaseSync, context: string) => {
  database
    .prepare(
      "INSERT INTO storage_metadata(key, value) VALUES ('container_cursor_secret', ?) ON CONFLICT(key) DO NOTHING",
    )
    .run(randomBytes(32).toString("hex"));
  const row = database
    .prepare(
      "SELECT value FROM storage_metadata WHERE key = 'container_cursor_secret'",
    )
    .get();
  const { value } = Schema.decodeUnknownSync(
    Schema.Struct({
      value: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  )(row);
  return (sequence: bigint): string =>
    `cursor_${String(sequence)}_${createHmac("sha256", value)
      .update(`${context}:${String(sequence)}`)
      .digest("hex")}`;
};
const cursorSequence = (
  cursor: string | undefined,
  sign: (sequence: bigint) => string,
): bigint => {
  if (cursor === undefined) return 0n;
  const match = /^cursor_([1-9][0-9]*)_[a-f0-9]{64}$/u.exec(cursor);
  if (match?.[1] === undefined) throw conflict();
  const sequence = BigInt(match[1]);
  if (sign(sequence) !== cursor) throw conflict();
  return sequence;
};
const pageRows = (
  database: DatabaseSync,
  request: ReadRequest,
  after: bigint,
) =>
  request.method === "container.list"
    ? statement(
        database,
        `${select} WHERE sequence > ? ORDER BY sequence LIMIT ?`,
      ).all(after, request.parameters.limit + 1)
    : statement(
        database,
        `SELECT project_id AS id, name, revision, sequence, created_at AS createdAt, updated_at AS updatedAt FROM projects WHERE container_id = ? AND sequence > ? ORDER BY sequence LIMIT ?`,
      ).all(
        request.parameters.containerId,
        after,
        request.parameters.limit + 1,
      );
const projectSummary = (row: unknown) => {
  const value = decodeRow(row);
  return {
    id: value.id,
    name: value.name,
    revision: value.revision.toString(),
  };
};
const readPage = (
  context: ContainerStoreContext,
  request: ReadRequest,
): ContainerResult => {
  const scope =
    request.method === "container.show" ? request.parameters.containerId : "";
  const container =
    scope === "" ? undefined : readContainer(context.database, scope);
  const cursorContext = JSON.stringify([
    context.actorId,
    request.method,
    scope,
    snapshot(context.database, scope),
    container?.revision,
  ]);
  const sign = cursorSigner(context.database, cursorContext);
  const rows = pageRows(
    context.database,
    request,
    cursorSequence(request.parameters.afterCursor, sign),
  );
  return pageResult({
    ...(container === undefined ? {} : { container }),
    limit: request.parameters.limit,
    rows,
    sign,
  });
};
const pageResult = (input: {
  readonly container?: Container;
  readonly limit: number;
  readonly rows: readonly unknown[];
  readonly sign: (sequence: bigint) => string;
}): ContainerResult => {
  const { container, limit, rows, sign } = input;
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  const next =
    rows.length > limit && last !== undefined
      ? { nextCursor: sign(decodeRow(last).sequence) }
      : {};
  return parseContainerResult(
    container === undefined
      ? { items: visible.map(fromRow), method: "container.list", ...next }
      : {
          container,
          method: "container.show",
          projects: visible.map(projectSummary),
          ...next,
        },
  );
};
export const executeContainerStoreRequest = (
  context: ContainerStoreContext,
  raw: ContainerRequest,
): ContainerResult => {
  const request = parseContainerRequest(raw);
  switch (request.method) {
    case "container.list":
    case "container.show":
      return readPage(context, request);
    case "container.create.preview":
    case "container.rename.preview":
      return preview(context, request);
    case "container.create.confirm":
    case "container.rename.confirm":
      return confirm(context, request);
  }
};
