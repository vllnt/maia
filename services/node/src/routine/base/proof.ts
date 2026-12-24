import { createHash, randomBytes } from "node:crypto";

import type {
  RoutineCreatePreviewResult,
  RoutineDisablePreviewResult,
  RoutineMovePreviewResult,
  RoutineRunPreviewResult,
  RoutineTriggerCreatePreviewResult,
  RoutineUpdatePreviewResult,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { StoreConnection } from "../../storage/transaction/index.js";

import { parseRoutineResult, type RoutineResult } from "./contract.js";

/** The statements a preview needs from the Node's connection: the store port's alone. */
type PreviewStore = Pick<StoreConnection, "prepare">;

/** Who issues or spends a preview, when, and the connection its row lives on. */
type ProofContext = {
  readonly actorId: string;
  readonly database: PreviewStore;
  readonly now: string;
};

/** The previews a confirmation can spend. */
export type RoutinePreview =
  | RoutineCreatePreviewResult
  | RoutineDisablePreviewResult
  | RoutineMovePreviewResult
  | RoutineRunPreviewResult
  | RoutineTriggerCreatePreviewResult
  | RoutineUpdatePreviewResult;

/** Long enough to read a schedule's next fires, short enough to stay a live decision. */
const previewTtlMs = 120_000;
const maximumPreviews = 256;

export const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const routineConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const missing = (what: string) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `The routine ${what} was not found.`,
  );

export const staleConfirmation = () =>
  routineConflict("The routine confirmation no longer matches its preview.");

/** Reads a stored JSON object; malformed text fails as a typed schema error. */
export const parseJsonObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const digestOf = (binding: unknown): string =>
  `sha256:${hash(JSON.stringify(binding))}`;

/** What every preview carries: its actor, lifetime, digest of the bound intent and one-time proof. */
export const issuance = (context: ProofContext, binding: unknown) => ({
  actorId: context.actorId,
  expiresAt: new Date(Date.parse(context.now) + previewTtlMs).toISOString(),
  inputDigest: digestOf(binding),
  issuedAt: context.now,
  proof: randomBytes(32).toString("base64url"),
});

/** Expired previews go first; the bound covers every actor's open previews. */
export const retainPreview = (
  database: PreviewStore,
  value: RoutinePreview,
): void => {
  database
    .prepare("DELETE FROM routine_previews WHERE expires_at <= ?")
    .run(value.issuedAt);
  if (
    database
      .prepare("SELECT 1 FROM routine_previews LIMIT ?")
      .all(maximumPreviews).length >= maximumPreviews ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(value.commandId) !== undefined
  )
    throw routineConflict(
      "The routine command or preview capacity is exhausted.",
    );
  const { proof, ...stored } = value;
  database
    .prepare(
      "INSERT INTO routine_previews(proof_digest, preview_json, expires_at) VALUES (?, ?, ?)",
    )
    .run(hash(proof), JSON.stringify(stored), value.expiresAt);
};

const isPreview = <TMethod extends RoutinePreview["method"]>(
  value: RoutineResult,
  method: TMethod,
): value is Extract<RoutinePreview, { method: TMethod }> =>
  value.method === method;

/** Reads the stored preview of one method a proof names; an unknown, reused or other-method proof fails closed. */
export const readPreview = <TMethod extends RoutinePreview["method"]>(
  database: PreviewStore,
  proof: string,
  method: TMethod,
): Extract<RoutinePreview, { method: TMethod }> => {
  const row = database
    .prepare(
      "SELECT preview_json AS previewJson FROM routine_previews WHERE proof_digest = ?",
    )
    .get(hash(proof));
  if (row === undefined) throw staleConfirmation();
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  const value = parseRoutineResult({ ...parseJsonObject(previewJson), proof });
  if (!isPreview(value, method)) throw staleConfirmation();
  return value;
};

/** A confirmation matches its preview when the actor, command, digest and lifetime all agree. */
export const requireFreshProof = (match: {
  readonly binding: unknown;
  readonly context: ProofContext;
  readonly preview: RoutinePreview;
  readonly request: {
    readonly commandId: string;
    readonly inputDigest: string;
  };
}): void => {
  const { binding, context, preview, request } = match;
  if (
    preview.actorId !== context.actorId ||
    preview.commandId !== request.commandId ||
    preview.inputDigest !== request.inputDigest ||
    preview.inputDigest !== digestOf(binding) ||
    context.now < preview.issuedAt ||
    context.now >= preview.expiresAt
  )
    throw staleConfirmation();
};

export const consumePreview = (database: PreviewStore, proof: string): void => {
  if (
    database
      .prepare("DELETE FROM routine_previews WHERE proof_digest = ?")
      .run(hash(proof))
      .changes.toString() !== "1"
  )
    throw staleConfirmation();
};

/** A confirmation spends the one-time proof of the preview of `method` that issued its `binding`. */
export const spendProof = (
  context: ProofContext,
  spent: {
    readonly binding: unknown;
    readonly method: RoutinePreview["method"];
    readonly parameters: {
      readonly commandId: string;
      readonly inputDigest: string;
      readonly proof: string;
    };
  },
): void => {
  const { binding, method, parameters } = spent;
  requireFreshProof({
    binding,
    context,
    preview: readPreview(context.database, parameters.proof, method),
    request: parameters,
  });
  consumePreview(context.database, parameters.proof);
};
