import type { DatabaseSync } from "node:sqlite";

import {
  MAX_LIVE_ROUTINES_PER_PROJECT,
  MAX_ROUTINE_PREVIEW_FIRES,
  type RoutineCreatePreviewResult,
  type RoutineSchedule,
  type RoutineTemplate,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { readAgent, sessionHarness } from "../agents/record/index.js";
import { findStoredConnection, servedExecutor } from "../connection/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { parseRoutineResult, type RoutineRequest } from "./contract.js";
import {
  agentDisabled,
  homeSessionOf,
  homeSessionUnavailable,
  lacksHomeSession,
} from "./home-session/index.js";
import {
  hash,
  issuance,
  retainPreview,
  routineConflict,
  type RoutineStoreContext,
} from "./proof.js";
import { admitSchedule } from "./schedule.js";

export type CreatePreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.create.preview" }
>;
export type CreateConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.create.confirm" }
>;
type CreateInput = (CreateConfirmRequest | CreatePreviewRequest)["parameters"];

/** The routine's identity follows from its create command, so a retry names the same routine. */
const routineIdOf = (actorId: string, commandId: string): string =>
  `routine_${hash(`routine|${actorId}|${commandId}`).slice(0, 32)}`;

/** A schedule's fields in a fixed order, so the digest never depends on the order a client sent them. */
const scheduleBinding = (schedule: RoutineSchedule) => {
  if ("event" in schedule) return { event: schedule.event };
  if ("at" in schedule) return { at: schedule.at };
  if ("everyMinutes" in schedule)
    return { everyMinutes: schedule.everyMinutes, startsAt: schedule.startsAt };
  return { expression: schedule.expression, timezone: schedule.timezone };
};

/** The Node reads the script before the store; a precheck it did not read fails closed. */
const requirePrecheckDigest = (context: RoutineStoreContext): string => {
  if (context.precheckDigest === undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "This Node does not run routine prechecks: it has no contained script runner.",
    );
  return context.precheckDigest;
};

/** A precheck runs before a time fire, so an event routine takes none. */
export const requirePrecheckOnTimeSchedule = (
  parameters: CreateInput,
): void => {
  if (parameters.precheck !== undefined && "event" in parameters.schedule)
    throw makeNodeRuntimeError(
      "routine_schedule_invalid",
      "A precheck runs before a time fire; an event routine takes none.",
    );
};

/**
 * The precheck a create binds: its command, its timeout and the digest of the
 * script files it names as the Workspace holds them when the Node reads them.
 * A script that changes between the preview and the confirmation changes the
 * digest, so the confirmation no longer matches.
 */
const precheckBinding = (
  context: RoutineStoreContext,
  precheck: CreateInput["precheck"],
) =>
  precheck === undefined
    ? undefined
    : {
        command: precheck.command,
        digest: requirePrecheckDigest(context),
        timeoutSeconds: precheck.timeoutSeconds,
      };

/** The exact intent a create confirmation must repeat. */
export const createBinding = (
  context: RoutineStoreContext,
  parameters: CreateInput,
  routineId: string,
) => {
  const { commandId, name, paused, precheck, schedule, template } = parameters;
  return {
    actorId: context.actorId,
    commandId,
    method: "routine.create.confirm",
    name,
    paused: paused === true,
    precheck: precheckBinding(context, precheck),
    routineId,
    schedule: scheduleBinding(schedule),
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

/**
 * The executor a fire would launch: the template's own executor when it names
 * no Connection, or the one its Connection serves when that Connection exists.
 * An Agent supplies its own route, so a template with one names none.
 */
export const templateExecutor = (
  database: DatabaseSync,
  template: RoutineTemplate,
): string | undefined => {
  if (template.connectionId === undefined) return template.executor;
  const stored = findStoredConnection(database, template.connectionId);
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
  requirePrecheckOnTimeSchedule(parameters);
  const nextFires = admitSchedule(
    parameters.schedule,
    context.now,
    MAX_ROUTINE_PREVIEW_FIRES,
  );
  requireTemplateTargets(context.database, parameters.template);
  requireLiveCapacity(context.database, parameters.template.projectId);
  const routineId = routineIdOf(context.actorId, parameters.commandId);
  const binding = createBinding(context, parameters, routineId);
  const value = parseRoutineResult({
    ...parameters,
    ...issuance(context, binding),
    method: "routine.create.preview",
    nextFires,
    ...(binding.precheck === undefined
      ? {}
      : { precheckDigest: binding.precheck.digest }),
    routineId,
  });
  if (value.method !== "routine.create.preview")
    throw routineConflict("The routine preview is invalid.");
  return value;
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
