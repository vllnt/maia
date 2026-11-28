import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { PROJECT_INSTRUCTIONS_AGGREGATE_TYPE } from "@maiaos/protocol";
import { Schema } from "effect";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  PROJECT_INSTRUCTIONS_PREVIEW_TTL_MS,
  type ProjectInstructionsRequest,
  type ProjectInstructionsResult,
  type ProjectInstructionsStoreContext,
} from "./contract.js";
import {
  instructionsDigest,
  readProjectInstructions,
  requireProject,
} from "./records.js";

type Preview = Extract<
  ProjectInstructionsRequest,
  { readonly method: "project.instructions.change.preview" }
>["parameters"];
type Confirm = Extract<
  ProjectInstructionsRequest,
  { readonly method: "project.instructions.change.confirm" }
>["parameters"];

const CONFIRM_METHOD = "project.instructions.change.confirm";

const noMatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The instructions confirmation no longer matches its preview or has expired.",
  );

/** A refusal that names the revision the instructions stand at, so the caller can read it and try again. */
const stale = (current: string, expected: string) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The Project instructions stand at revision ${current}, not the expected revision ${expected}.`,
    true,
  );

/** The revision a Project's instructions stand at; a Project that never had any stands at 0. */
const currentRevision = (database: DatabaseSync, projectId: string): string =>
  readProjectInstructions(database, projectId)?.revision ?? "0";

const requireRevision = (
  database: DatabaseSync,
  projectId: string,
  expected: string,
): void => {
  const current = currentRevision(database, projectId);
  if (current !== expected) throw stale(current, expected);
};

/**
 * What a preview binds and a confirmation repeats: the operation, the actor,
 * the command, the Project at the revision named and the text itself, so other
 * text needs another preview.
 */
const changeDigest = (actorId: string, input: Preview): string =>
  `sha256:${hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: CONFIRM_METHOD,
      projectId: input.projectId,
      text: input.text,
    }),
  )}`;

/** What a proof seals: the digest and the instant the preview expires. */
const proofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;

/**
 * What the change will do, refused when the revision is stale. Nothing
 * persists until the confirmation.
 */
export const previewInstructionsChange = (
  context: ProjectInstructionsStoreContext,
  input: Preview,
): ProjectInstructionsResult => {
  requireProject(context.database, input.projectId);
  requireRevision(context.database, input.projectId, input.expectedRevision);
  const validUntil = new Date(
    Date.parse(context.now) + PROJECT_INSTRUCTIONS_PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = changeDigest(context.actorId, input);
  return {
    actorId: context.actorId,
    commandId: input.commandId,
    expectedRevision: input.expectedRevision,
    inputDigest,
    method: "project.instructions.change.preview",
    projectId: input.projectId,
    proof: context.previewProofs.seal(proofBinding(inputDigest, validUntil)),
    text: input.text,
    validUntil,
  };
};

/** A new confirmation carries what this Node's preview minted for this actor and input, within its expiry. */
const requireMinted = (
  context: ProjectInstructionsStoreContext,
  input: Confirm,
): void => {
  const minted = context.previewProofs.matches(
    proofBinding(input.inputDigest, input.validUntil),
    input.proof,
  );
  if (!minted || Date.parse(context.now) >= Date.parse(input.validUntil))
    throw noMatch();
};

const identityOf = (actorId: string, input: Confirm) => ({
  actorId,
  commandId: input.commandId,
  method: CONFIRM_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.project-instructions/command/v1",
        actorId,
        CONFIRM_METHOD,
        [input.commandId, input.projectId, input.expectedRevision, input.text],
      ]),
    )
    .digest("hex"),
});

const insertInstructions = (
  { database, now }: ProjectInstructionsStoreContext,
  input: Confirm,
  digest: string,
): void => {
  database
    .prepare(
      `INSERT INTO project_instructions(project_id, revision, text, digest, updated_at, command_id)
       VALUES (?, 1, ?, ?, ?, ?)`,
    )
    .run(input.projectId, input.text, digest, now, input.commandId);
};

/** One compare-and-set on the revision; a row another change moved matches nothing. */
const updateInstructions = (
  { database, now }: ProjectInstructionsStoreContext,
  input: Confirm,
  digest: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE project_instructions SET revision = revision + 1, text = ?, digest = ?,
         updated_at = ?, command_id = ?
       WHERE project_id = ? AND revision = ?`,
    )
    .run(
      input.text,
      digest,
      now,
      input.commandId,
      input.projectId,
      Number(input.expectedRevision),
    );
  if (changed.changes !== 1)
    throw stale(
      currentRevision(database, input.projectId),
      input.expectedRevision,
    );
};

const writeInstructions = (
  context: ProjectInstructionsStoreContext,
  input: Confirm,
  digest: string,
): void => {
  if (input.expectedRevision === "0") {
    insertInstructions(context, input, digest);
    return;
  }
  updateInstructions(context, input, digest);
};

const decodeStoredResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ digest: Schema.String })),
);

/** The receipt keeps the digest and the revision, never the text. */
const resultOf = (
  context: ProjectInstructionsStoreContext,
  input: Confirm,
  persisted: PersistedCommandResult,
): ProjectInstructionsResult => ({
  actorId: context.actorId,
  commandId: input.commandId,
  delivery: persisted.duplicate ? "duplicate" : "new",
  digest: decodeStoredResult(persisted.resultJson).digest,
  expectedRevision: input.expectedRevision,
  inputDigest: input.inputDigest,
  method: CONFIRM_METHOD,
  projectId: input.projectId,
  receipt: commandReceiptFromPersisted(input.commandId, persisted),
  revision: persisted.aggregateRevision,
});

/** The journal entry of a change: its command identity, its `project.instructions.changed` event and its result. */
const journalEntry = (
  identity: ReturnType<typeof identityOf>,
  input: Confirm,
  digest: string,
) => {
  const revision = (BigInt(input.expectedRevision) + 1n).toString();
  return {
    ...identity,
    aggregateId: input.projectId,
    aggregateType: PROJECT_INSTRUCTIONS_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      digest,
      previousRevision: input.expectedRevision,
      projectId: input.projectId,
      revision,
    }),
    eventType: "project.instructions.changed",
    expectedRevision: BigInt(input.expectedRevision),
    resultJson: JSON.stringify({ digest, revision }),
    targetId: input.projectId,
    targetType: PROJECT_INSTRUCTIONS_AGGREGATE_TYPE,
  };
};

/**
 * Journals one change with its receipt and its `project.instructions.changed`
 * event in a single transaction, at the revision the caller expects. A
 * command id already used returns its first receipt, even after the preview
 * expired; a new one needs a live, matching preview.
 */
export const confirmInstructionsChange = (
  context: ProjectInstructionsStoreContext,
  input: Confirm,
): ProjectInstructionsResult => {
  if (input.inputDigest !== changeDigest(context.actorId, input))
    throw noMatch();
  const identity = identityOf(context.actorId, input);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined) return resultOf(context, input, existing);
  requireMinted(context, input);
  requireProject(context.database, input.projectId);
  requireRevision(context.database, input.projectId, input.expectedRevision);
  const digest = instructionsDigest(input.text);
  return resultOf(
    context,
    input,
    commitCommandWithMutation({
      database: context.database,
      input: journalEntry(identity, input, digest),
      mutate: () => {
        writeInstructions(context, input, digest);
      },
      recordedAt: context.now,
    }),
  );
};
