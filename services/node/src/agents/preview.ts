import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { AgentChange, AgentsChangePreviewResult } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../canonical-json/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { type AgentsRequest, parseAgentsResult } from "./contract.js";
import { readAgent } from "./record/index.js";
import { requireAgentReferences, requireProject } from "./references.js";

/**
 * `randomBytes` mints Agent IDs, so a test can make them predictable.
 * `proofKey` keys the proofs; the Node makes it once and never stores it.
 * Call `sampleNow` once a write holds the SQLite lock, never while it waits.
 */
export type AgentsStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly proofKey: Uint8Array;
  readonly randomBytes: (size: number) => Uint8Array;
  readonly sampleNow: () => string;
};

/** The context inside a write transaction, stamped with the instant that transaction began. */
export type AgentsWriteContext = Omit<AgentsStoreContext, "sampleNow"> & {
  readonly now: string;
};

export type ChangePreviewRequest = Extract<
  AgentsRequest,
  { method: "agents.change.preview" }
>;
export type ChangeConfirmRequest = Extract<
  AgentsRequest,
  { method: "agents.change.confirm" }
>;

/** Matches the hold and container confirmation proofs. */
const previewTtlMs = 30_000;
const maximumPreviews = 256;

export const agentsConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

/** The exact intent a confirmation must repeat; a create binds the id the Node chose. */
export const changeBinding = (
  actorId: string,
  input: {
    readonly agentId: string;
    readonly change: AgentChange;
    readonly commandId: string;
  },
) => ({
  actorId,
  agentId: input.agentId,
  change: input.change,
  commandId: input.commandId,
  method: "agents.change.confirm",
});

export const digestOf = (binding: unknown): string =>
  `sha256:${hash(canonicalJson(binding))}`;

const openPreviewRowSchema = Schema.Struct({
  previewJson: Schema.fromJsonString(
    Schema.Struct({
      agentId: Schema.String,
      change: Schema.Unknown,
      expiresAt: Schema.String,
      issuedAt: Schema.String,
    }),
  ),
});
type OpenPreview = (typeof openPreviewRowSchema.Type)["previewJson"];

/**
 * A keyed digest of what the proof unlocks. The store keeps its hash, never the
 * proof. The same preview in the same window always earns the same proof, so a
 * retry can hand back the proof a lost reply carried.
 */
const proofFor = (
  key: Uint8Array,
  input: { readonly expiresAt: string; readonly inputDigest: string },
): string =>
  createHmac("sha256", key)
    .update(`${input.inputDigest}\n${input.expiresAt}`)
    .digest("base64url");

/** A retry keeps the window of the open preview; a new preview opens one now. */
const windowOf = (
  context: AgentsWriteContext,
  open: OpenPreview | undefined,
) =>
  open === undefined
    ? {
        expiresAt: new Date(
          Date.parse(context.now) + previewTtlMs,
        ).toISOString(),
        issuedAt: context.now,
      }
    : { expiresAt: open.expiresAt, issuedAt: open.issuedAt };

/** The Agent a revise or disable targets, which must still be active at the expected revision. */
const currentTarget = (
  context: AgentsWriteContext,
  change: Exclude<AgentChange, { kind: "create" }>,
) => {
  const { actorId, database } = context;
  const current = readAgent(database, change.agentId);
  if (
    current.state !== "active" ||
    current.revision !== change.expectedRevision
  )
    throw agentsConflict("The Agent is not active at that revision.");
  if (change.kind === "revise")
    requireAgentReferences(database, {
      actorId,
      agentId: current.id,
      projectId: current.projectId,
      spec: change.spec,
    });
  return { agentId: current.id, current };
};

/**
 * Every check an Agent create runs before the Node keeps a preview: its
 * Project exists, and what its spec points at exists, with the actor who
 * confirms as the accountable one.
 */
export const requireAgentCreate = (
  database: DatabaseSync,
  input: Parameters<typeof requireAgentReferences>[1],
): void => {
  requireProject(database, input.projectId);
  requireAgentReferences(database, input);
};

/** A create keeps the ID `reserved` by an earlier preview of its command, or mints one. */
const targetOf = (
  context: AgentsWriteContext,
  change: AgentChange,
  reserved: string | undefined,
) => {
  if (change.kind !== "create") return currentTarget(context, change);
  const agentId =
    reserved ?? `agent_${Buffer.from(context.randomBytes(16)).toString("hex")}`;
  requireAgentCreate(context.database, {
    actorId: context.actorId,
    agentId,
    projectId: change.projectId,
    spec: change.spec,
  });
  return { agentId };
};

const makePreview = (
  context: AgentsWriteContext,
  request: ChangePreviewRequest,
  open: OpenPreview | undefined,
): AgentsChangePreviewResult => {
  const { change, commandId } = request.parameters;
  const target = targetOf(context, change, open?.agentId);
  const inputDigest = digestOf(
    changeBinding(context.actorId, {
      agentId: target.agentId,
      change,
      commandId,
    }),
  );
  const { expiresAt, issuedAt } = windowOf(context, open);
  const value = parseAgentsResult({
    actorId: context.actorId,
    expiresAt,
    issuedAt,
    proof: proofFor(context.proofKey, { expiresAt, inputDigest }),
    ...target,
    change,
    commandId,
    inputDigest,
    method: "agents.change.preview",
  });
  if (value.method !== "agents.change.preview")
    throw agentsConflict("The Agent preview is invalid.");
  return value;
};

/** What this actor's earlier, unexpired preview of a command fixed: the Agent, the change and the window. */
const openPreview = (context: AgentsWriteContext, commandId: string) => {
  const row = context.database
    .prepare(
      "SELECT preview_json AS previewJson FROM agent_previews WHERE actor_id = ? AND command_id = ?",
    )
    .get(context.actorId, commandId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(openPreviewRowSchema)(row).previewJson;
};

/** A retry reuses its row; a new command needs room among every actor's open previews. */
const requireRoom = (
  database: DatabaseSync,
  input: { readonly commandId: string; readonly isRetry: boolean },
): void => {
  if (
    (!input.isRetry &&
      database
        .prepare("SELECT 1 FROM agent_previews LIMIT ?")
        .all(maximumPreviews).length >= maximumPreviews) ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(input.commandId) !== undefined
  )
    throw agentsConflict("The Agent command or preview capacity is exhausted.");
};

/** A command keeps one preview row; a retry in the same window rewrites it unchanged. */
const retainPreview = (
  database: DatabaseSync,
  input: {
    readonly isRetry: boolean;
    readonly value: AgentsChangePreviewResult;
  },
): void => {
  const { isRetry, value } = input;
  requireRoom(database, { commandId: value.commandId, isRetry });
  const { proof, ...stored } = value;
  database
    .prepare(
      `INSERT INTO agent_previews(actor_id, command_id, proof_digest, preview_json, expires_at)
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
  context: AgentsStoreContext,
  body: (write: AgentsWriteContext) => TValue,
): TValue => {
  const { sampleNow, ...fixed } = context;
  return inImmediateTransaction(fixed.database, () =>
    body({ ...fixed, now: sampleNow() }),
  );
};

/**
 * One actor and command fix one preview. The same change gets the same reply
 * (Agent ID, digest, proof and expiry) until the preview expires; a different
 * change under that command ID fails.
 */
export const previewChange = (
  context: AgentsStoreContext,
  request: ChangePreviewRequest,
): AgentsChangePreviewResult =>
  inWriteTransaction(context, (write) => {
    const { change, commandId } = request.parameters;
    write.database
      .prepare("DELETE FROM agent_previews WHERE expires_at <= ?")
      .run(write.now);
    const open = openPreview(write, commandId);
    if (
      open !== undefined &&
      canonicalJson(open.change) !== canonicalJson(change)
    )
      throw agentsConflict(
        "The command ID was already used for a different Agent change.",
      );
    const value = makePreview(write, request, open);
    retainPreview(write.database, { isRetry: open !== undefined, value });
    return value;
  });

/** Reads the stored preview a proof names; an unknown or reused proof fails closed. */
export const readPreview = (
  database: DatabaseSync,
  proof: string,
): AgentsChangePreviewResult => {
  const row = database
    .prepare(
      "SELECT preview_json AS previewJson FROM agent_previews WHERE proof_digest = ?",
    )
    .get(hash(proof));
  if (row === undefined)
    throw agentsConflict(
      "The Agent confirmation no longer matches its preview.",
    );
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  const value = parseAgentsResult({ ...decodeJsonObject(previewJson), proof });
  if (value.method !== "agents.change.preview")
    throw agentsConflict("The Agent preview is invalid.");
  return value;
};

export const consumePreview = (database: DatabaseSync, proof: string): void => {
  if (
    database
      .prepare("DELETE FROM agent_previews WHERE proof_digest = ?")
      .run(hash(proof))
      .changes.toString() !== "1"
  )
    throw agentsConflict(
      "The Agent confirmation no longer matches its preview.",
    );
};
