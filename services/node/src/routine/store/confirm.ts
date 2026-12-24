import {
  type Routine,
  ROUTINE_AGGREGATE_TYPE,
  ROUTINE_SCHEMA_VERSION,
  type RoutineCreatePreviewResult,
  type RoutineDisablePreviewResult,
  routineDisablePreviewResultSchema,
  type RoutineRunPreviewResult,
  routineRunPreviewResultSchema,
  routineSchema,
} from "@maiaos/protocol";

import { requireActiveProject } from "../../hold/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { storeConnection } from "../../storage/transaction/index.js";
import type { RoutineRequest } from "../base/index.js";
import { requireRunnable } from "../base/index.js";
import {
  consumePreview,
  hash,
  issuance,
  readPreview,
  requireFreshProof,
  retainPreview,
  routineConflict,
  spendProof,
} from "../base/index.js";
import {
  insertRoutine,
  moveEventCursorToHead,
  readRoutine,
  type RoutineStoreContext,
  updateRoutineState,
} from "../base/index.js";
import { admitSchedule } from "../schedule/index.js";

import {
  createBinding,
  type CreateConfirmRequest,
  requireLiveCapacity,
  requireTemplateTargets,
} from "./preview.js";

export type TransitionRequest = Extract<
  RoutineRequest,
  { method: "routine.disable.confirm" | "routine.pause" | "routine.resume" }
>;
export type DisablePreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.disable.preview" }
>;
export type RunConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.run.confirm" }
>;
/** The previewed changes: a disable and a run. */
type PreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.disable.preview" | "routine.run.preview" }
>;
type ConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.disable.confirm" | "routine.run.confirm" }
>;

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
export const createIdentity = (
  actorId: string,
  request: CreateConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      actorId,
      commandId: request.parameters.commandId,
      inputDigest: request.parameters.inputDigest,
      name: request.parameters.name,
      paused: request.parameters.paused === true,
      precheck: request.parameters.precheck,
      proof: request.parameters.proof,
      schedule: request.parameters.schedule,
      template: request.parameters.template,
    }),
  ),
});

/** A disable or run confirmation also binds its digest and proof, so a replay with other ones conflicts. */
export const transitionIdentity = (
  actorId: string,
  request: RunConfirmRequest | TransitionRequest,
) => {
  const { method, parameters } = request;
  return {
    actorId,
    commandId: parameters.commandId,
    method,
    requestDigest: hash(
      JSON.stringify({
        actorId,
        commandId: parameters.commandId,
        expectedRevision: parameters.expectedRevision,
        ...("proof" in parameters
          ? { inputDigest: parameters.inputDigest, proof: parameters.proof }
          : {}),
        method,
        routineId: parameters.routineId,
      }),
    ),
  };
};

const requireCreateProof = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
) => {
  const preview = readPreview(
    context.database,
    request.parameters.proof,
    "routine.create.preview",
  );
  requireFreshProof({
    binding: createBinding(context, request.parameters, preview.routineId),
    context,
    preview,
    request: request.parameters,
  });
  return preview;
};

const createdCommand = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
  routine: Routine,
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...createIdentity(context.actorId, request),
  aggregateId: routine.id,
  aggregateType: ROUTINE_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    routineId: routine.id,
    schedule: routine.schedule,
    template: routine.template,
  }),
  eventType: "routine.created",
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
    routine,
  }),
  targetId: routine.id,
  targetType: ROUTINE_AGGREGATE_TYPE,
});

/**
 * A routine created paused has no next fire until a resume schedules one, and
 * an event routine never has one: `firstSlot` is the cron schedule's first slot,
 * absent for an event schedule. Its template omits the mode unless the routine
 * continues, as every later read does.
 */
const newRoutine = (
  context: RoutineStoreContext,
  preview: RoutineCreatePreviewResult,
  firstSlot: string | undefined,
): Routine => {
  const paused = preview.paused === true;
  const { mode, ...template } = preview.template;
  return routineSchema.parse({
    confirmedBy: context.actorId,
    createdAt: context.now,
    id: preview.routineId,
    name: preview.name,
    ...(paused || firstSlot === undefined ? {} : { nextFireAt: firstSlot }),
    ...(preview.precheck === undefined
      ? {}
      : { precheck: { ...preview.precheck, digest: preview.precheckDigest } }),
    revision: "1",
    schedule: preview.schedule,
    schemaVersion: ROUTINE_SCHEMA_VERSION,
    state: paused ? "paused" : "active",
    template: mode === "continue" ? { ...template, mode } : template,
    updatedAt: context.now,
  });
};

/**
 * One transaction stores the routine, spends the proof and records the receipt
 * and event. The routine goes in after its own `routine.created` event, so an
 * event routine starts reading after it.
 */
export const commitCreate = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
): PersistedCommandResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const preview = requireCreateProof(context, request);
    const [firstSlot] = admitSchedule(preview.schedule, context.now, 1);
    requireTemplateTargets(context.database, preview.template);
    requireActiveProject(context.database, preview.template.projectId);
    requireLiveCapacity(
      storeConnection(context.database),
      preview.template.projectId,
    );
    const routine = newRoutine(context, preview, firstSlot);
    consumePreview(context.database, request.parameters.proof);
    const committed = commitCommandInCurrentTransaction(
      context.database,
      createdCommand(context, request, routine),
      context.now,
    );
    insertRoutine(context.database, routine);
    return committed;
  });

type RoutineState = Routine["state"];

type TransitionSpec = {
  readonly event: string;
  readonly from: readonly RoutineState[];
  readonly to: RoutineState;
  readonly verb: string;
};

/** The states each transition leaves and enters, the event it records and its verb. */
const TRANSITIONS = {
  disable: {
    event: "routine.disabled",
    from: ["active", "paused"],
    to: "disabled",
    verb: "disable",
  },
  pause: {
    event: "routine.paused",
    from: ["active"],
    to: "paused",
    verb: "pause",
  },
  resume: {
    event: "routine.resumed",
    from: ["paused"],
    to: "active",
    verb: "resume",
  },
} as const satisfies Record<string, TransitionSpec>;

const transitionOf = (method: TransitionRequest["method"]): TransitionSpec => {
  switch (method) {
    case "routine.disable.confirm":
      return TRANSITIONS.disable;
    case "routine.pause":
      return TRANSITIONS.pause;
    case "routine.resume":
      return TRANSITIONS.resume;
  }
};

/** A transition needs the revision the caller read, a state it leaves and a clock not behind the routine. */
const requireTransitionable = (
  context: RoutineStoreContext,
  current: Routine,
  request: Pick<DisablePreviewRequest | TransitionRequest, "parameters"> & {
    readonly method: TransitionRequest["method"];
  },
): void => {
  const { from, verb } = transitionOf(request.method);
  if (
    current.revision !== request.parameters.expectedRevision ||
    !from.includes(current.state) ||
    context.now < current.updatedAt
  )
    throw routineConflict(`The routine cannot ${verb} at that revision.`);
};

/**
 * Pause and disable drop the next fire; resume schedules the next one after
 * now, and refuses a once routine whose instant has passed. An event routine
 * has no next fire to drop or schedule.
 */
const transitioned = (
  context: RoutineStoreContext,
  current: Routine,
  request: TransitionRequest,
): Routine => {
  const { to } = transitionOf(request.method);
  const { nextFireAt: _previous, ...rest } = current;
  requireTransitionable(context, current, request);
  const [nextFireAt] =
    to === "active" && !("event" in current.schedule)
      ? admitSchedule(current.schedule, context.now, 1)
      : [];
  return routineSchema.parse({
    ...rest,
    ...(nextFireAt === undefined ? {} : { nextFireAt }),
    revision: advanceSignedSqliteInteger(BigInt(current.revision)).toString(),
    state: to,
    updatedAt: context.now,
  });
};

const transitionCommand = (
  context: RoutineStoreContext,
  request: TransitionRequest,
  routine: Routine,
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...transitionIdentity(context.actorId, request),
  aggregateId: routine.id,
  aggregateType: ROUTINE_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    routineId: routine.id,
    state: routine.state,
  }),
  eventType: transitionOf(request.method).event,
  resultJson: JSON.stringify({ method: request.method, routine }),
  targetId: routine.id,
  targetType: ROUTINE_AGGREGATE_TYPE,
});

/** The exact intent a disable or run confirmation must repeat. */
const confirmBinding = (
  actorId: string,
  parameters: PreviewRequest["parameters"],
  method: ConfirmRequest["method"],
) => ({
  actorId,
  commandId: parameters.commandId,
  expectedRevision: parameters.expectedRevision,
  method,
  routineId: parameters.routineId,
});

/** A preview checks what its confirmation will check, and names that confirmation. */
const admitPreview = (
  context: RoutineStoreContext,
  current: Routine,
  { method, parameters }: PreviewRequest,
) => {
  if (method === "routine.disable.preview") {
    requireTransitionable(context, current, {
      method: "routine.disable.confirm",
      parameters,
    });
    return {
      confirmation: "routine.disable.confirm",
      schema: routineDisablePreviewResultSchema,
    } as const;
  }
  requireRunnable(context.database, current, parameters.expectedRevision);
  return {
    confirmation: "routine.run.confirm",
    schema: routineRunPreviewResultSchema,
  } as const;
};

/**
 * Disable ends the schedule for good and a run starts a Session, so a person
 * previews either first; the preview names the routine.
 */
export const previewConfirmed = (
  context: RoutineStoreContext,
  request: PreviewRequest,
): RoutineDisablePreviewResult | RoutineRunPreviewResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const { method, parameters } = request;
    const current = readRoutine(
      storeConnection(context.database),
      parameters.routineId,
    );
    const { confirmation, schema } = admitPreview(context, current, request);
    const value = schema.parse({
      ...parameters,
      ...issuance(
        context,
        confirmBinding(context.actorId, parameters, confirmation),
      ),
      method,
      name: current.name,
    });
    retainPreview(context.database, value);
    return value;
  });

/** A disable or run confirmation spends the one-time proof of its own preview, inside the kernel's transaction after its lookup misses. */
export const spendConfirmationProof = (
  context: RoutineStoreContext,
  { method, parameters }: ConfirmRequest,
): void => {
  spendProof(context, {
    binding: confirmBinding(context.actorId, parameters, method),
    method:
      method === "routine.run.confirm"
        ? "routine.run.preview"
        : "routine.disable.preview",
    parameters,
  });
};

/**
 * Pause, resume and a confirmed disable compare-and-set the revision the caller
 * read, inside the kernel's write transaction; a disable's proof is already
 * spent in it. A resume moves an event routine to the journal's head, so the
 * events of its pause never fire it, its own `routine.resumed` event included.
 */
export const commitTransition = (
  context: RoutineStoreContext,
  request: TransitionRequest,
): PersistedCommandResult => {
  const routine = transitioned(
    context,
    readRoutine(
      storeConnection(context.database),
      request.parameters.routineId,
    ),
    request,
  );
  updateRoutineState(
    storeConnection(context.database),
    routine,
    request.parameters.expectedRevision,
  );
  const committed = commitCommandInCurrentTransaction(
    context.database,
    transitionCommand(context, request, routine),
    context.now,
  );
  if (request.method === "routine.resume")
    moveEventCursorToHead(context.database, routine.id);
  return committed;
};
