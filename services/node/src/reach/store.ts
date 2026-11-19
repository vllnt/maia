import { createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { isReachBind } from "../runtime/node-api/reach-bind/index.js";
import {
  commitCommand,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import type { ReachChange } from "./controller.js";

// The setting lives in the journal: the `node`/`reach` stream holds its
// revision and each confirmation's receipt holds the value it stored. Reach is
// off until the first confirmation (D-230).
const STREAM = { aggregateId: "reach", aggregateType: "node" } as const;
const METHOD = "node.reach.confirm";
const PREVIEW_TTL_MS = 30_000;

const decodeResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      bind: Schema.optionalKey(
        Schema.Struct({ address: Schema.String, port: Schema.Number }),
      ),
    }),
  ),
);
const decodeRow = Schema.decodeUnknownSync(
  Schema.Struct({ resultJson: Schema.String }),
);

/** The stored setting and its revision, 0 before the first confirmation. */
export type ReachSetting = ReachChange & { readonly revision: string };

/** What a person repeats to confirm a change: the normalized change, the revision it starts from and the proof of the Node's preview. */
export type ReachConfirmation = {
  readonly change: ReachChange;
  readonly commandId: string;
  readonly inputDigest: string;
  readonly proof: string;
  readonly revision: string;
  readonly validUntil: string;
};

/** The setting a confirmation stored, and whether a retry replayed it. */
export type ReachReceipt = ReachChange & {
  readonly receiptId: string;
  readonly replayed: boolean;
  readonly revision: string;
};

/** `proofKey` keys the proofs; the Node makes it once and never stores it. */
export type ReachStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly proofKey: Uint8Array;
  readonly sampleNow: () => string;
};

/** The setting the latest confirmation stored. */
export const readReachSetting = (database: DatabaseSync): ReachSetting => {
  const revision = getAggregateRevision(database, STREAM);
  if (revision === undefined) return { revision: "0" };
  const row = database
    .prepare(
      `SELECT result_json AS resultJson FROM command_receipts
       WHERE method = ? AND target_type = ? AND target_id = ? AND aggregate_revision = ?`,
    )
    .get(METHOD, STREAM.aggregateType, STREAM.aggregateId, BigInt(revision));
  const { bind } = decodeResult(decodeRow(row).resultJson);
  return { ...(bind === undefined ? {} : { bind }), revision };
};

/** The change reduced to the fields it binds; a bind outside the policy fails. */
const requireChange = ({ bind }: ReachChange): ReachChange => {
  if (bind === undefined) return {};
  if (!isReachBind(bind))
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The reach bind must be a private IPv4 address with a port from 1024 to 65535.",
    );
  return { bind: { address: bind.address, port: bind.port } };
};

/** The digest and proof a preview mints: the digest binds the operation, actor, command, change and revision; the proof adds the expiry. */
const seal = (
  context: ReachStoreContext,
  input: Omit<ReachConfirmation, "inputDigest" | "proof">,
) => {
  const inputDigest = hash(
    canonicalJson({
      actorId: context.actorId,
      change: input.change,
      commandId: input.commandId,
      method: METHOD,
      revision: input.revision,
    }),
  );
  const proof = createHmac("sha256", context.proofKey)
    .update(`${inputDigest}\n${input.validUntil}`)
    .digest("base64url");
  return { inputDigest, proof };
};

/** Nothing persists: the Node verifies the proof again when the confirmation arrives. */
export const previewReach = (
  context: ReachStoreContext,
  input: { readonly change: ReachChange; readonly commandId: string },
): ReachConfirmation => {
  const bound = {
    change: requireChange(input.change),
    commandId: input.commandId,
    revision: readReachSetting(context.database).revision,
    validUntil: new Date(
      Date.parse(context.sampleNow()) + PREVIEW_TTL_MS,
    ).toISOString(),
  };
  return { ...bound, ...seal(context, bound) };
};

/** A new confirmation must carry what a preview mints for this actor and must not have expired. */
const requireMatch = (
  context: ReachStoreContext,
  request: ReachConfirmation,
  change: ReachChange,
): void => {
  const sealed = seal(context, { ...request, change });
  if (
    request.inputDigest !== sealed.inputDigest ||
    request.proof.length !== sealed.proof.length ||
    !timingSafeEqual(Buffer.from(request.proof), Buffer.from(sealed.proof)) ||
    context.sampleNow() >= request.validUntil
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The reach confirmation no longer matches its preview or has expired.",
    );
};

const receiptOf = (stored: PersistedCommandResult): ReachReceipt => ({
  ...decodeResult(stored.resultJson),
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});

const commitChange = (
  context: ReachStoreContext,
  request: ReachConfirmation,
  identity: Parameters<typeof findPersistedCommand>[1],
) =>
  commitCommand(
    context.database,
    {
      ...identity,
      ...STREAM,
      eventPayloadJson: JSON.stringify(request.change),
      eventType: "node.reach.changed",
      expectedRevision: BigInt(request.revision),
      resultJson: JSON.stringify(request.change),
      targetId: STREAM.aggregateId,
      targetType: STREAM.aggregateType,
    },
    context.sampleNow(),
  );

/** A retry replays its receipt, even after the proof expires. A new confirmation commits, and the commit is the compare-and-set on the preview's revision. */
export const confirmReach = (
  context: ReachStoreContext,
  request: ReachConfirmation,
): ReachReceipt => {
  const { actorId, database } = context;
  const change = requireChange(request.change);
  const identity = {
    actorId,
    commandId: request.commandId,
    method: METHOD,
    requestDigest: hash(canonicalJson({ actorId, ...request })),
  };
  const prior = findPersistedCommand(database, identity);
  if (prior === undefined) requireMatch(context, request, change);
  return receiptOf(
    prior ?? commitChange(context, { ...request, change }, identity),
  );
};
