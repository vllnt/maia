import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  SESSION_SPAWN_CAPS_TARGET,
  type SessionSpawnCaps,
  sessionSpawnCapsRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import type { PreviewProofs } from "../preview-proof/index.js";

import { readSpawnCaps } from "./caps.js";

type Preview = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.spawn-caps.preview" }
>["parameters"];
type Confirm = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.spawn-caps.confirm" }
>["parameters"];
type PreviewResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: "session.spawn-caps.preview" }
>;
type ConfirmResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: "session.spawn-caps.confirm" }
>;

/** What a change reads and writes: the Node's connection, its one set of preview proofs, the actor and the instant. */
export type SpawnCapsChangeContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
  readonly previewProofs: PreviewProofs;
};

const CONFIRM_METHOD = "session.spawn-caps.confirm";

/** A preview stays confirmable this long; a person confirms within it. */
const PREVIEW_TTL_MS = 30_000;

const noMatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The spawn caps confirmation no longer matches its preview or has expired.",
  );

/** A refusal that names the revision the caps stand at, so the caller can read them and try again. */
const requireRevision = (database: DatabaseSync, expected: string): void => {
  const { revision } = readSpawnCaps(database);
  if (revision !== expected)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The spawn caps stand at revision ${revision}, not the expected revision ${expected}.`,
      true,
    );
};

/** What a preview binds and a confirmation repeats: the operation, the actor, the command, the revision and the three caps. */
const changeDigest = (actorId: string, input: Preview): string =>
  hash(
    canonicalJson({
      actorId,
      caps: input.caps,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: CONFIRM_METHOD,
    }),
  );

const proofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;

/** The caps now beside the caps a confirmation would leave; nothing persists until the confirmation. */
export const previewSpawnCaps = (
  context: SpawnCapsChangeContext,
  input: Preview,
): PreviewResult => {
  const current = readSpawnCaps(context.database);
  requireRevision(context.database, input.expectedRevision);
  const validUntil = new Date(
    Date.parse(context.now) + PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = changeDigest(context.actorId, input);
  return {
    caps: input.caps,
    commandId: input.commandId,
    current,
    expectedRevision: input.expectedRevision,
    inputDigest,
    method: "session.spawn-caps.preview",
    proof: context.previewProofs.seal(proofBinding(inputDigest, validUntil)),
    validUntil,
  };
};

const identityOf = (actorId: string, input: Confirm) => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-spawn-caps/command/v1",
        actorId,
        CONFIRM_METHOD,
        input.commandId,
        input.expectedRevision,
        input.caps.concurrency,
        input.caps.depth,
        input.caps.fanOut,
      ]),
    )
    .digest("hex"),
});

const writeCaps = (
  database: DatabaseSync,
  caps: SessionSpawnCaps,
  now: string,
): void => {
  database
    .prepare(
      `INSERT INTO session_spawn_caps(stream, max_depth, max_fan_out, max_concurrency, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(stream) DO UPDATE SET
         max_depth = excluded.max_depth,
         max_fan_out = excluded.max_fan_out,
         max_concurrency = excluded.max_concurrency,
         updated_at = excluded.updated_at`,
    )
    .run(
      SESSION_SPAWN_CAPS_TARGET.id,
      caps.depth,
      caps.fanOut,
      caps.concurrency,
      now,
    );
};

const storedSchema = Schema.fromJsonString(
  Schema.Struct({
    caps: Schema.Struct({
      concurrency: Schema.Number,
      depth: Schema.Number,
      fanOut: Schema.Number,
    }),
    updatedAt: Schema.String,
  }),
);
const decodeStored = Schema.decodeUnknownSync(storedSchema);

/** The receipt and the caps it set, read back from the journal, so a replay answers as the first confirmation did. */
const resultOf = (
  commandId: string,
  persisted: PersistedCommandResult,
): ConfirmResult => {
  const stored = decodeStored(persisted.resultJson);
  return {
    caps: sessionSpawnCapsRecordSchema.parse({
      caps: stored.caps,
      revision: persisted.aggregateRevision,
      source: "node",
      updatedAt: stored.updatedAt,
    }),
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: CONFIRM_METHOD,
    receipt: commandReceiptFromPersisted(commandId, persisted),
  };
};

/** The change, its receipt and its event in one transaction at the expected revision. */
const commitChange = (
  context: SpawnCapsChangeContext,
  input: Confirm,
): PersistedCommandResult => {
  const previous = readSpawnCaps(context.database).caps;
  return commitCommandWithMutation({
    database: context.database,
    input: {
      ...identityOf(context.actorId, input),
      aggregateId: SESSION_SPAWN_CAPS_TARGET.id,
      aggregateType: SESSION_SPAWN_CAPS_TARGET.type,
      eventPayloadJson: JSON.stringify({ caps: input.caps, previous }),
      eventType: "session.spawn-caps.changed",
      expectedRevision: BigInt(input.expectedRevision),
      resultJson: JSON.stringify({ caps: input.caps, updatedAt: context.now }),
      targetId: SESSION_SPAWN_CAPS_TARGET.id,
      targetType: SESSION_SPAWN_CAPS_TARGET.type,
    },
    mutate: () => {
      writeCaps(context.database, input.caps, context.now);
    },
    recordedAt: context.now,
  });
};

/**
 * Journals one change with its receipt and its `session.spawn-caps.changed`
 * event in a single transaction, at the revision the caller expects. A
 * command ID already used returns its first receipt, even after the preview
 * expired; a new one needs a live preview this Node minted.
 */
export const confirmSpawnCaps = (
  context: SpawnCapsChangeContext,
  input: Confirm,
): ConfirmResult => {
  if (input.inputDigest !== changeDigest(context.actorId, input))
    throw noMatch();
  const existing = findPersistedCommand(
    context.database,
    identityOf(context.actorId, input),
  );
  if (existing !== undefined) return resultOf(input.commandId, existing);
  const minted = context.previewProofs.matches(
    proofBinding(input.inputDigest, input.validUntil),
    input.proof,
  );
  if (!minted || Date.parse(context.now) >= Date.parse(input.validUntil))
    throw noMatch();
  requireRevision(context.database, input.expectedRevision);
  return resultOf(input.commandId, commitChange(context, input));
};
