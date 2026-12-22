import { createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  SKILLS_SYNC_AGGREGATE_TYPE,
  type SkillsSyncPreviewParameters,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommand,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import type { SetPin } from "./session-skills/index.js";

// A Workspace's pin lives in the journal: the `skills`/`sync.<workspace>`
// stream holds its revision, and each confirmation's receipt holds the pin it
// recorded. The receipt before the latest one is the pin a rollback restores.
const METHOD = "skills.sync.confirm";
const PREVIEW_TTL_MS = 300_000;

const streamOf = (workspace: string) =>
  ({
    aggregateId: `sync.${workspace}`,
    aggregateType: SKILLS_SYNC_AGGREGATE_TYPE,
  }) as const;

type Kind = "apply" | "rollback";
type Change = SkillsSyncPreviewParameters["change"];

const digestText = Schema.String;
const decodeStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literals(["apply", "rollback"]),
      pin: Schema.Struct({
        digest: digestText,
        skills: Schema.Array(
          Schema.Struct({
            digest: digestText,
            files: Schema.Array(
              Schema.Struct({ digest: digestText, path: Schema.String }),
            ),
            name: Schema.String,
          }),
        ),
        source: Schema.Struct({ commit: Schema.String }),
      }),
      previousDigest: Schema.optionalKey(digestText),
    }),
  ),
);
const decodeRow = Schema.decodeUnknownSync(
  Schema.Struct({ resultJson: Schema.String }),
);

/** What a confirmation recorded: the pin, how it came about and the digest it replaced. */
export type StoredPin = {
  readonly kind: Kind;
  readonly pin: SetPin;
  readonly previousDigest?: string;
};

/** A Workspace's revision with the pin the latest confirmation recorded and the one before it. */
export type SkillsSyncState = {
  readonly current?: StoredPin;
  readonly previous?: StoredPin;
  readonly revision: string;
};

/** What a person repeats to confirm: the change, the revision it starts from and the Node's proof of its preview. */
export type SkillsSyncConfirmation = {
  readonly change: Change;
  readonly commandId: string;
  readonly inputDigest: string;
  readonly proof: string;
  readonly revision: string;
  readonly validUntil: string;
  readonly workspace: string;
};

export type SkillsSyncReceipt = {
  readonly digest: string;
  readonly kind: Kind;
  readonly previousDigest?: string;
  readonly receiptId: string;
  readonly replayed: boolean;
  readonly revision: string;
  readonly source: SetPin["source"];
  readonly workspace: string;
};

/** `proofKey` keys the proofs; the Node makes it once and never stores it. */
export type SkillsSyncStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly proofKey: Uint8Array;
  readonly sampleNow: () => string;
};

const storedAt = (
  database: DatabaseSync,
  workspace: string,
  revision: bigint,
): StoredPin | undefined => {
  const stream = streamOf(workspace);
  const row = database
    .prepare(
      `SELECT result_json AS resultJson FROM command_receipts
       WHERE method = ? AND target_type = ? AND target_id = ? AND aggregate_revision = ?`,
    )
    .get(METHOD, stream.aggregateType, stream.aggregateId, revision);
  return row === undefined
    ? undefined
    : decodeStored(decodeRow(row).resultJson);
};

/** The latest pin and the one before it; revision 0 and no pin before the first confirmation. */
export const readSkillsSyncState = (
  database: DatabaseSync,
  workspace: string,
): SkillsSyncState => {
  const revision = getAggregateRevision(database, streamOf(workspace));
  if (revision === undefined) return { revision: "0" };
  const latest = BigInt(revision);
  const current = storedAt(database, workspace, latest);
  const previous =
    latest > 1n ? storedAt(database, workspace, latest - 1n) : undefined;
  return {
    ...(current === undefined ? {} : { current }),
    ...(previous === undefined ? {} : { previous }),
    revision,
  };
};

/** The change reduced to what the proof binds: its kind and, for an apply, the set's declared digest and source. */
const boundChange = (change: Change) =>
  change.kind === "rollback"
    ? { kind: change.kind }
    : {
        digest: change.set.digest,
        kind: change.kind,
        source: change.set.source,
      };

/** The digest and proof a preview mints: the digest binds the operation, actor, command, Workspace, change and revision; the proof adds the expiry. */
const seal = (
  context: SkillsSyncStoreContext,
  input: Omit<SkillsSyncConfirmation, "inputDigest" | "proof">,
) => {
  const inputDigest = hash(
    canonicalJson({
      actorId: context.actorId,
      change: boundChange(input.change),
      commandId: input.commandId,
      method: METHOD,
      revision: input.revision,
      workspace: input.workspace,
    }),
  );
  const proof = createHmac("sha256", context.proofKey)
    .update(`${inputDigest}\n${input.validUntil}`)
    .digest("base64url");
  return { inputDigest, proof };
};

/** Nothing persists: the Node verifies the proof again when the confirmation arrives. */
export const mintConfirmation = (
  context: SkillsSyncStoreContext,
  input: {
    readonly change: Change;
    readonly commandId: string;
    readonly revision: string;
    readonly workspace: string;
  },
) => {
  const validUntil = new Date(
    Date.parse(context.sampleNow()) + PREVIEW_TTL_MS,
  ).toISOString();
  return {
    commandId: input.commandId,
    revision: input.revision,
    validUntil,
    workspace: input.workspace,
    ...seal(context, { ...input, validUntil }),
  };
};

const requireMatch = (
  context: SkillsSyncStoreContext,
  request: SkillsSyncConfirmation,
): void => {
  const sealed = seal(context, request);
  if (
    request.inputDigest !== sealed.inputDigest ||
    request.proof.length !== sealed.proof.length ||
    !timingSafeEqual(Buffer.from(request.proof), Buffer.from(sealed.proof)) ||
    context.sampleNow() >= request.validUntil
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The skills confirmation no longer matches its preview or has expired.",
    );
};

const identityOf = (
  context: SkillsSyncStoreContext,
  request: SkillsSyncConfirmation,
) => ({
  actorId: context.actorId,
  commandId: request.commandId,
  method: METHOD,
  requestDigest: hash(
    canonicalJson({
      actorId: context.actorId,
      change: boundChange(request.change),
      commandId: request.commandId,
      inputDigest: request.inputDigest,
      proof: request.proof,
      revision: request.revision,
      validUntil: request.validUntil,
      workspace: request.workspace,
    }),
  ),
});

const receiptOf = (
  stored: PersistedCommandResult,
  workspace: string,
): SkillsSyncReceipt => {
  const { kind, pin, previousDigest } = decodeStored(stored.resultJson);
  return {
    digest: pin.digest,
    kind,
    ...(previousDigest === undefined ? {} : { previousDigest }),
    receiptId: stored.receiptId,
    replayed: stored.duplicate,
    revision: stored.aggregateRevision,
    source: pin.source,
    workspace,
  };
};

/**
 * A retry replays its receipt, even after the proof expires. A new
 * confirmation must carry the proof of a preview for this actor and not have
 * expired, and then yields nothing: the caller applies the set and records it.
 */
export const admitConfirmation = (
  context: SkillsSyncStoreContext,
  request: SkillsSyncConfirmation,
): SkillsSyncReceipt | undefined => {
  const prior = findPersistedCommand(
    context.database,
    identityOf(context, request),
  );
  if (prior !== undefined) return receiptOf(prior, request.workspace);
  requireMatch(context, request);
  return undefined;
};

/** Records the pin as the next revision of the Workspace; the commit is the compare-and-set on the preview's revision. */
export const recordPin = (
  context: SkillsSyncStoreContext,
  request: SkillsSyncConfirmation,
  stored: StoredPin,
): SkillsSyncReceipt => {
  const stream = streamOf(request.workspace);
  const resultJson = JSON.stringify(stored);
  return receiptOf(
    commitCommand(
      context.database,
      {
        ...identityOf(context, request),
        ...stream,
        eventPayloadJson: JSON.stringify({
          digest: stored.pin.digest,
          kind: stored.kind,
        }),
        eventType: "skills.sync.changed",
        expectedRevision: BigInt(request.revision),
        resultJson,
        targetId: stream.aggregateId,
        targetType: stream.aggregateType,
      },
      context.sampleNow(),
    ),
    request.workspace,
  );
};
