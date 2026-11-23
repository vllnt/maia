import {
  type Routine,
  ROUTINE_SCHEMA_VERSION,
  type RoutineCreatePreviewResult,
  type RoutineDisablePreviewResult,
  routineDisablePreviewResultSchema,
  type RoutineRunPreviewResult,
  routineRunPreviewResultSchema,
  routineSchema,
} from "@maiaos/protocol";

import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import type { RoutineRequest } from "./contract.js";
import { requireRunnable } from "./fires.js";
import {
  createBinding,
  type CreateConfirmRequest,
  requireLiveCapacity,
  requireTemplateTargets,
} from "./preview.js";
import {
  consumePreview,
  hash,
  issuance,
  readPreview,
  requireFreshProof,
  retainPreview,
  routineConflict,
  type RoutineStoreContext,
} from "./proof.js";
import {
  insertRoutine,
  readRoutine,
  ROUTINE_AGGREGATE_TYPE,
  updateRoutineState,
} from "./record.js";
import { nextSlot, parseSchedule, validateSchedule } from "./schedule.js";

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
    binding: createBinding(
      context.actorId,
      request.parameters,
      preview.routineId,
    ),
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
 * A routine created paused has no next fire until a resume schedules one. Its
 * template omits the mode unless the routine continues, as every later read does.
 */
const newRoutine = (
  context: RoutineStoreContext,
  preview: RoutineCreatePreviewResult,
  cron: ReturnType<typeof validateSchedule>,
): Routine => {
  const paused = preview.paused === true;
  const { mode, ...template } = preview.template;
  return routineSchema.parse({
    confirmedBy: context.actorId,
    createdAt: context.now,
    id: preview.routineId,
    name: preview.name,
    ...(paused ? {} : { nextFireAt: nextSlot(cron, context.now) }),
    revision: "1",
    schedule: preview.schedule,
    schemaVersion: ROUTINE_SCHEMA_VERSION,
    state: paused ? "paused" : "active",
    template: mode === "continue" ? { ...template, mode } : template,
    updatedAt: context.now,
  });
};

/** One transaction stores the routine, spends the proof and records the receipt and event. */
export const commitCreate = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    const preview = requireCreateProof(context, request);
    const cron = validateSchedule(preview.schedule);
    requireTemplateTargets(context.database, preview.template);
    requireLiveCapacity(context.database, preview.template.projectId);
    const routine = newRoutine(context, preview, cron);
    insertRoutine(context.database, routine);
    consumePreview(context.database, request.parameters.proof);
    return commitCommandInCurrentTransaction(
      context.database,
      createdCommand(context, request, routine),
      context.now,
    );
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

/** Pause and disable drop the next fire; resume schedules the next one after now. */
const transitioned = (
  context: RoutineStoreContext,
  current: Routine,
  request: TransitionRequest,
): Routine => {
  const { to } = transitionOf(request.method);
  const { nextFireAt: _previous, ...rest } = current;
  requireTransitionable(context, current, request);
  return routineSchema.parse({
    ...rest,
    ...(to === "active"
      ? { nextFireAt: nextSlot(parseSchedule(current.schedule), context.now) }
      : {}),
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
  inImmediateTransaction(context.database, () => {
    const { method, parameters } = request;
    const current = readRoutine(context.database, parameters.routineId);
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

/** A disable or run confirmation spends the one-time proof of its own preview. */
export const spendConfirmationProof = (
  context: RoutineStoreContext,
  { method, parameters }: ConfirmRequest,
): void => {
  const preview = readPreview(
    context.database,
    parameters.proof,
    method === "routine.run.confirm"
      ? "routine.run.preview"
      : "routine.disable.preview",
  );
  requireFreshProof({
    binding: confirmBinding(context.actorId, parameters, method),
    context,
    preview,
    request: parameters,
  });
  consumePreview(context.database, parameters.proof);
};

/** Pause, resume and a confirmed disable compare-and-set the revision the caller read. */
export const commitTransition = (
  context: RoutineStoreContext,
  request: TransitionRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    if (request.method === "routine.disable.confirm")
      spendConfirmationProof(context, request);
    const routine = transitioned(
      context,
      readRoutine(context.database, request.parameters.routineId),
      request,
    );
    updateRoutineState(
      context.database,
      routine,
      request.parameters.expectedRevision,
    );
    return commitCommandInCurrentTransaction(
      context.database,
      transitionCommand(context, request, routine),
      context.now,
    );
  });
