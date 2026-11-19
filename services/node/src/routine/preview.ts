import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_LIVE_ROUTINES_PER_PROJECT,
  MAX_ROUTINE_PREVIEW_FIRES,
  type RoutineCreatePreviewResult,
  type RoutineDisablePreviewResult,
  type RoutineRunPreviewResult,
  type RoutineTemplate,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { readAgent, sessionHarness } from "../agents/record/index.js";
import { findStoredConnection, servedExecutor } from "../connection/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  parseRoutineResult,
  type RoutineRequest,
  type RoutineResult,
} from "./contract.js";
import {
  agentDisabled,
  homeSessionOf,
  homeSessionUnavailable,
  lacksHomeSession,
} from "./home-session/index.js";
import { nextSlots, validateSchedule } from "./schedule.js";

export type RoutineStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
};

export type CreatePreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.create.preview" }
>;
export type CreateConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.create.confirm" }
>;
type CreateInput = (CreateConfirmRequest | CreatePreviewRequest)["parameters"];

/** The previews a confirmation can spend. */
export type RoutinePreview =
  | RoutineCreatePreviewResult
  | RoutineDisablePreviewResult
  | RoutineRunPreviewResult;

/** Long enough to read a schedule's next fires, short enough to stay a live decision. */
const previewTtlMs = 120_000;
const maximumPreviews = 256;

export const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const routineConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const staleConfirmation = () =>
  routineConflict("The routine confirmation no longer matches its preview.");

/** Reads a stored JSON object; malformed text fails as a typed schema error. */
export const parseJsonObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** The routine's identity follows from its create command, so a retry names the same routine. */
const routineIdOf = (actorId: string, commandId: string): string =>
  `routine_${hash(`routine|${actorId}|${commandId}`).slice(0, 32)}`;

/** The exact intent a create confirmation must repeat. */
export const createBinding = (
  actorId: string,
  parameters: CreateInput,
  routineId: string,
) => {
  const { commandId, name, paused, schedule, template } = parameters;
  return {
    actorId,
    commandId,
    method: "routine.create.confirm",
    name,
    paused: paused === true,
    routineId,
    schedule: { expression: schedule.expression, timezone: schedule.timezone },
    template: {
      agentId: template.agentId,
      connectionId: template.connectionId,
      executor: template.executor,
      mode: template.mode,
      model: template.model,
      projectId: template.projectId,
      prompt: template.prompt,
    },
  };
};

export const digestOf = (binding: unknown): string =>
  `sha256:${hash(JSON.stringify(binding))}`;

/** What every preview carries: its actor, lifetime, digest of the bound intent and one-time proof. */
export const issuance = (context: RoutineStoreContext, binding: unknown) => ({
  actorId: context.actorId,
  expiresAt: new Date(Date.parse(context.now) + previewTtlMs).toISOString(),
  inputDigest: digestOf(binding),
  issuedAt: context.now,
  proof: randomBytes(32).toString("base64url"),
});

const missing = (what: string) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `The routine ${what} was not found.`,
  );

/**
 * A routine names an existing Project and either one of its active Agents or a
 * Connection that can serve its template as a Session would bind it: a
 * mistyped identifier, an Agent of another Project, an Agent whose harness
 * cannot start a Session yet, or a template no fire
 * could ever launch, fails closed. A routine that continues its Agent's home
 * Session also needs that Session now. An Agent's own Connection is its
 * revision's to name, so a fire checks it, not the create.
 */
export const requireTemplateTargets = (
  database: DatabaseSync,
  template: RoutineTemplate,
): void => {
  if (
    database
      .prepare("SELECT 1 FROM projects WHERE project_id = ?")
      .get(template.projectId) === undefined
  )
    throw missing(`Project ${template.projectId}`);
  if (template.agentId !== undefined) {
    if (
      database
        .prepare("SELECT 1 FROM agents WHERE agent_id = ? AND project_id = ?")
        .get(template.agentId, template.projectId) === undefined
    )
      throw missing(`Agent ${template.agentId}`);
    const agent = readAgent(database, template.agentId);
    if (agent.state !== "active") throw agentDisabled(agent.id);
    sessionHarness(agent);
    if (lacksHomeSession(template, homeSessionOf(database, agent)))
      throw homeSessionUnavailable(agent.id);
    return;
  }
  if (template.connectionId === undefined) return;
  const stored = findStoredConnection(database, template.connectionId);
  if (stored === undefined)
    throw missing(`Connection ${template.connectionId}`);
  servedExecutor(stored.connection, template);
};

/** The executor a template's Connection would run, when the template names one that exists. */
export const templateExecutor = (
  database: DatabaseSync,
  template: RoutineTemplate,
): string | undefined => {
  const stored =
    template.connectionId === undefined
      ? undefined
      : findStoredConnection(database, template.connectionId);
  return stored === undefined
    ? undefined
    : servedExecutor(stored.connection, template);
};

/** Active and paused routines count; a disabled one frees its slot. */
export const requireLiveCapacity = (
  database: DatabaseSync,
  projectId: string,
): void => {
  const row = Schema.decodeUnknownSync(Schema.Struct({ live: Schema.Number }))(
    database
      .prepare(
        "SELECT COUNT(*) AS live FROM routines WHERE project_id = ? AND state <> 'disabled'",
      )
      .get(projectId),
  );
  if (row.live >= MAX_LIVE_ROUTINES_PER_PROJECT)
    throw makeNodeRuntimeError(
      "routine_limit_reached",
      `Project ${projectId} already has ${String(MAX_LIVE_ROUTINES_PER_PROJECT)} routines; disable one first.`,
    );
};

const makeCreatePreview = (
  context: RoutineStoreContext,
  request: CreatePreviewRequest,
): RoutineCreatePreviewResult => {
  const { parameters } = request;
  const cron = validateSchedule(parameters.schedule);
  requireTemplateTargets(context.database, parameters.template);
  requireLiveCapacity(context.database, parameters.template.projectId);
  const routineId = routineIdOf(context.actorId, parameters.commandId);
  const value = parseRoutineResult({
    ...parameters,
    ...issuance(context, createBinding(context.actorId, parameters, routineId)),
    method: "routine.create.preview",
    nextFires: nextSlots(cron, context.now, MAX_ROUTINE_PREVIEW_FIRES),
    routineId,
  });
  if (value.method !== "routine.create.preview")
    throw routineConflict("The routine preview is invalid.");
  return value;
};

/** Expired previews go first; the bound covers every actor's open previews. */
export const retainPreview = (
  database: DatabaseSync,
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

export const previewCreate = (
  context: RoutineStoreContext,
  request: CreatePreviewRequest,
): RoutineCreatePreviewResult =>
  inImmediateTransaction(context.database, () => {
    const value = makeCreatePreview(context, request);
    retainPreview(context.database, value);
    return value;
  });

const isPreview = <TMethod extends RoutinePreview["method"]>(
  value: RoutineResult,
  method: TMethod,
): value is Extract<RoutinePreview, { method: TMethod }> =>
  value.method === method;

/** Reads the stored preview of one method a proof names; an unknown, reused or other-method proof fails closed. */
export const readPreview = <TMethod extends RoutinePreview["method"]>(
  database: DatabaseSync,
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
  readonly context: RoutineStoreContext;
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

export const consumePreview = (database: DatabaseSync, proof: string): void => {
  if (
    database
      .prepare("DELETE FROM routine_previews WHERE proof_digest = ?")
      .run(hash(proof))
      .changes.toString() !== "1"
  )
    throw staleConfirmation();
};
