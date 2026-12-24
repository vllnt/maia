import type { DatabaseSync } from "node:sqlite";

import {
  MAX_LIVE_ROUTINES_PER_PROJECT,
  MAX_ROUTINE_PREVIEW_FIRES,
  type RoutineCreatePreviewResult,
  type RoutineTemplate,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  findAgent,
  readAgent,
  sessionHarness,
} from "../../agents/record/index.js";
import {
  findStoredConnection,
  servedExecutor,
} from "../../connection/index.js";
import { requireActiveProject } from "../../hold/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type StoreConnection,
  storeConnection,
} from "../../storage/transaction/index.js";
import type { RoutineStoreContext } from "../base/index.js";
import { parseRoutineResult, type RoutineRequest } from "../base/index.js";
import {
  hash,
  issuance,
  missing,
  retainPreview,
  routineConflict,
} from "../base/index.js";
import {
  agentDisabled,
  homeSessionOf,
  homeSessionUnavailable,
  requireTargetSession,
} from "../home-session/index.js";
import {
  admitSchedule,
  requirePrecheckOnTimeSchedule,
  scheduleBinding,
} from "../schedule/index.js";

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

/** The Node reads the script before the store; a precheck it did not read fails closed. */
const requirePrecheckDigest = (context: RoutineStoreContext): string => {
  if (context.precheckDigest === undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "This Node does not run routine prechecks: it has no contained script runner.",
    );
  return context.precheckDigest;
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
      sessionId: template.sessionId,
    },
  };
};

/** An active Agent of the routine's Project whose harness starts a Session, and its home Session when the routine continues it. */
const requireAgent = (
  database: DatabaseSync,
  template: RoutineTemplate,
  agentId: string,
): void => {
  if (
    storeConnection(database)
      .prepare("SELECT 1 FROM agents WHERE agent_id = ? AND project_id = ?")
      .get(agentId, template.projectId) === undefined
  )
    throw missing(`Agent ${agentId}`);
  const agent = readAgent(database, agentId);
  if (agent.state !== "active") throw agentDisabled(agent.id);
  sessionHarness(agent);
  if (template.mode === "continue" && template.sessionId === undefined) {
    const { problem, sessionId } = homeSessionOf(database, agent);
    if (sessionId === undefined)
      throw homeSessionUnavailable(agent.id, problem);
  }
};

/**
 * A routine names an existing Project and either one of its active Agents or a
 * Connection that can serve its template as a Session would bind it: a
 * mistyped identifier, an Agent of another Project, an Agent whose harness
 * cannot start a Session yet, or a template no fire
 * could ever launch, fails closed. A routine that continues its Agent's home
 * Session, or the exact Session it targets, also needs that Session now. An
 * Agent's own Connection is its
 * revision's to name, so a fire checks it, not the create.
 */
export const requireTemplateTargets = (
  database: DatabaseSync,
  template: RoutineTemplate,
): void => {
  if (
    storeConnection(database)
      .prepare("SELECT 1 FROM projects WHERE project_id = ?")
      .get(template.projectId) === undefined
  )
    throw missing(`Project ${template.projectId}`);
  requireTargetSession(database, template);
  if (template.agentId !== undefined) {
    requireAgent(database, template, template.agentId);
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

/** The executor a fire launches: its Agent's harness, since an Agent supplies the route, or the template's own. */
export const fireExecutor = (
  database: DatabaseSync,
  template: RoutineTemplate,
): string | undefined =>
  template.agentId === undefined
    ? templateExecutor(database, template)
    : findAgent(database, template.agentId)?.spec.harness;

/** Active and paused routines count; a disabled one frees its slot. */
export const requireLiveCapacity = (
  store: StoreConnection,
  projectId: string,
): void => {
  const row = Schema.decodeUnknownSync(Schema.Struct({ live: Schema.BigInt }))(
    store
      .prepare(
        "SELECT COUNT(*) AS live FROM routines WHERE project_id = ? AND state <> 'disabled'",
      )
      .get(projectId),
  );
  if (row.live >= BigInt(MAX_LIVE_ROUTINES_PER_PROJECT))
    throw makeNodeRuntimeError(
      "routine_limit_reached",
      `Project ${projectId} already has ${String(MAX_LIVE_ROUTINES_PER_PROJECT)} routines; disable one first.`,
    );
};

/**
 * Every check a routine create runs before the Node keeps a preview: the
 * schedule, its precheck, its targets and its Project's capacity. A routine
 * whose Project is still to create has no `template` yet, so the check
 * covers its schedule alone. Answers the next fires a preview lists.
 */
export const requireRoutineCreate = (
  { database, now }: Pick<RoutineStoreContext, "database" | "now">,
  input: {
    readonly precheck?: CreateInput["precheck"];
    readonly schedule: CreateInput["schedule"];
    readonly template?: RoutineTemplate;
  },
): readonly string[] => {
  requirePrecheckOnTimeSchedule(input);
  const nextFires = admitSchedule(
    input.schedule,
    now,
    MAX_ROUTINE_PREVIEW_FIRES,
  );
  if (input.template !== undefined) {
    requireTemplateTargets(database, input.template);
    requireActiveProject(database, input.template.projectId);
    requireLiveCapacity(storeConnection(database), input.template.projectId);
  }
  return nextFires;
};

const makeCreatePreview = (
  context: RoutineStoreContext,
  request: CreatePreviewRequest,
): RoutineCreatePreviewResult => {
  const { parameters } = request;
  const nextFires = requireRoutineCreate(context, parameters);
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
  storeConnection(context.database).inImmediateTransaction(() => {
    const value = makeCreatePreview(context, request);
    retainPreview(context.database, value);
    return value;
  });
