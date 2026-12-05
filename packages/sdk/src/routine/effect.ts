import {
  type LocalNodeRequestPayload,
  type RoutineCreateConfirmParameters,
  type RoutineCreateConfirmResult,
  routineCreateConfirmResultSchema,
  type RoutineCreatePreviewParameters,
  type RoutineCreatePreviewResult,
  routineCreatePreviewResultSchema,
  type RoutineDisableConfirmParameters,
  routineDisableConfirmResultSchema,
  type RoutineDisablePreviewParameters,
  routineDisablePreviewResultSchema,
  type RoutineListParameters,
  type RoutineListResult,
  routineListResultSchema,
  type RoutineMoveConfirmParameters,
  type RoutineMoveConfirmResult,
  routineMoveConfirmResultSchema,
  type RoutineMovePreviewParameters,
  type RoutineMovePreviewResult,
  routineMovePreviewResultSchema,
  routinePauseResultSchema,
  routineResumeResultSchema,
  type RoutineRunConfirmParameters,
  type RoutineRunConfirmResult,
  routineRunConfirmResultSchema,
  routineRunPreviewResultSchema,
  type RoutineRunsParameters,
  type RoutineRunsResult,
  routineRunsResultSchema,
  type RoutineShowParameters,
  type RoutineShowResult,
  routineShowResultSchema,
  type RoutineTransitionParameters,
  type RoutineTriggerCreateConfirmParameters,
  type RoutineTriggerCreateConfirmResult,
  routineTriggerCreateConfirmResultSchema,
  type RoutineTriggerCreatePreviewParameters,
  type RoutineTriggerCreatePreviewResult,
  routineTriggerCreatePreviewResultSchema,
  type RoutineTriggerDisableParameters,
  type RoutineTriggerDisableResult,
  routineTriggerDisableResultSchema,
  type RoutineTriggerFilter,
  type RoutineTriggerListParameters,
  type RoutineTriggerListResult,
  routineTriggerListResultSchema,
  type RoutineUpdateConfirmParameters,
  type RoutineUpdateConfirmResult,
  routineUpdateConfirmResultSchema,
  type RoutineUpdatePreviewParameters,
  type RoutineUpdatePreviewResult,
  routineUpdatePreviewResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import {
  type LocalNodeRequestOptions,
  MaiaClientError,
} from "../request/index.js";

import type { RoutineClient } from "./routine.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The routine response did not match the request.",
    );
};

type Created = Pick<
  RoutineCreatePreviewParameters,
  "commandId" | "name" | "precheck" | "schedule" | "template"
>;

/** A precheck's command and timeout; a created routine's also carries its digest. */
const precheckOf = ({ precheck }: Created) =>
  precheck === undefined
    ? undefined
    : { command: precheck.command, timeoutSeconds: precheck.timeoutSeconds };

/** The Node echoes the name, precheck, schedule and template it bound. */
const createMatches = (result: Created, input: Created): boolean =>
  result.commandId === input.commandId &&
  result.name === input.name &&
  JSON.stringify(precheckOf(result)) === JSON.stringify(precheckOf(input)) &&
  JSON.stringify(result.schedule) === JSON.stringify(input.schedule) &&
  result.template.projectId === input.template.projectId;

const parsePreview = (
  value: unknown,
  parameters: RoutineCreatePreviewParameters,
): RoutineCreatePreviewResult => {
  const result = routineCreatePreviewResultSchema.parse(value);
  requireMatch(createMatches(result, parameters));
  return result;
};

const parseConfirmation = (
  value: unknown,
  parameters: RoutineCreateConfirmParameters,
): RoutineCreateConfirmResult => {
  const result = routineCreateConfirmResultSchema.parse(value);
  requireMatch(
    result.inputDigest === parameters.inputDigest &&
      createMatches(
        { ...result.routine, commandId: result.commandId },
        parameters,
      ),
  );
  return result;
};

const parseList = (
  value: unknown,
  parameters: RoutineListParameters,
): RoutineListResult => {
  const result = routineListResultSchema.parse(value);
  requireMatch(
    result.items.length <= parameters.limit &&
      result.items.every(
        (routine) =>
          (parameters.state === undefined ||
            routine.state === parameters.state) &&
          (parameters.projectId === undefined ||
            routine.template.projectId === parameters.projectId),
      ),
  );
  return result;
};

/** A runs page holds at most `limit` fires, each of the routine asked for when one was. */
const parseRuns = (
  value: unknown,
  parameters: RoutineRunsParameters,
): RoutineRunsResult => {
  const result = routineRunsResultSchema.parse(value);
  requireMatch(
    result.items.length <= parameters.limit &&
      result.items.every(
        (fire) =>
          parameters.routineId === undefined ||
          fire.routineId === parameters.routineId,
      ),
  );
  return result;
};

const parseShow = (
  value: unknown,
  parameters: RoutineShowParameters,
): RoutineShowResult => {
  const result = routineShowResultSchema.parse(value);
  requireMatch(
    result.routine.id === parameters.routineId &&
      result.fires.every((fire) => fire.routineId === parameters.routineId),
  );
  return result;
};

/** A disable or run preview names the routine, revision and command it answers. */
const parseTransitionPreview =
  <TResult extends RoutineTransitionParameters>(schema: {
    readonly parse: (value: unknown) => TResult;
  }) =>
  (value: unknown, parameters: RoutineTransitionParameters): TResult => {
    const result = schema.parse(value);
    requireMatch(
      result.commandId === parameters.commandId &&
        result.expectedRevision === parameters.expectedRevision &&
        result.routineId === parameters.routineId,
    );
    return result;
  };
const parseDisablePreview = parseTransitionPreview(
  routineDisablePreviewResultSchema,
);
const parseRunPreview = parseTransitionPreview(routineRunPreviewResultSchema);

/** A confirmed run names the routine and command it answers. */
const parseRun = (
  value: unknown,
  parameters: RoutineRunConfirmParameters,
): RoutineRunConfirmResult => {
  const result = routineRunConfirmResultSchema.parse(value);
  requireMatch(
    result.fire.routineId === parameters.routineId &&
      result.receipt.commandId === parameters.commandId,
  );
  return result;
};

type RoutineTransitionResultShape = {
  readonly receipt: { readonly commandId: string };
  readonly routine: { readonly id: string };
};

/** A change result names the routine and command it answers. */
const parseChange =
  <TResult extends RoutineTransitionResultShape>(schema: {
    readonly parse: (value: unknown) => TResult;
  }) =>
  (
    value: unknown,
    parameters: Pick<RoutineTransitionParameters, "commandId" | "routineId">,
  ): TResult => {
    const result = schema.parse(value);
    requireMatch(
      result.routine.id === parameters.routineId &&
        result.receipt.commandId === parameters.commandId,
    );
    return result;
  };

const parseUpdatePreviewTarget = parseTransitionPreview(
  routineUpdatePreviewResultSchema,
);
const parseUpdateChange = parseChange(routineUpdateConfirmResultSchema);
const parseMovePreviewTarget = parseTransitionPreview(
  routineMovePreviewResultSchema,
);
const parseMoveChange = parseChange(routineMoveConfirmResultSchema);

/** An update preview echoes each field the update names, and no other. */
const parseUpdatePreview = (
  value: unknown,
  parameters: RoutineUpdatePreviewParameters,
): RoutineUpdatePreviewResult => {
  const result = parseUpdatePreviewTarget(value, parameters);
  requireMatch(
    result.agentId === parameters.agentId &&
      result.prompt === parameters.prompt &&
      result.sessionId === parameters.sessionId &&
      JSON.stringify(result.schedule) === JSON.stringify(parameters.schedule),
  );
  return result;
};

/** An updated routine holds each value the update names, and lists it as changed. */
const parseUpdate = (
  value: unknown,
  parameters: RoutineUpdateConfirmParameters,
): RoutineUpdateConfirmResult => {
  const result = parseUpdateChange(value, parameters);
  const { schedule, template } = result.routine;
  const named = [
    ["agentId", parameters.agentId, template.agentId],
    ["prompt", parameters.prompt, template.prompt],
    ["schedule", JSON.stringify(parameters.schedule), JSON.stringify(schedule)],
    ["sessionId", parameters.sessionId, template.sessionId],
  ] as const;
  requireMatch(
    named.every(([field, asked, held]) =>
      asked === undefined
        ? !result.changed.includes(field)
        : asked === held && result.changed.includes(field),
    ),
  );
  return result;
};

/** A move preview names the destination Project asked for. */
const parseMovePreview = (
  value: unknown,
  parameters: RoutineMovePreviewParameters,
): RoutineMovePreviewResult => {
  const result = parseMovePreviewTarget(value, parameters);
  requireMatch(result.projectId === parameters.projectId);
  return result;
};

/** A moved routine sits in the destination Project asked for. */
const parseMove = (
  value: unknown,
  parameters: RoutineMoveConfirmParameters,
): RoutineMoveConfirmResult => {
  const result = parseMoveChange(value, parameters);
  requireMatch(result.routine.template.projectId === parameters.projectId);
  return result;
};

type TriggerCreated = Pick<
  RoutineTriggerCreatePreviewParameters,
  "commandId" | "filters" | "ratePerMinute" | "routineId"
>;

/** Filters compare by value, so the order a client wrote their keys in never matters. */
const sameFilters = (
  left: readonly RoutineTriggerFilter[],
  right: readonly RoutineTriggerFilter[],
): boolean =>
  left.length === right.length &&
  left.every(
    (filter, index) =>
      filter.path === right[index]?.path &&
      filter.equals === right[index]?.equals,
  );

/** The Node echoes the routine, filters and rate it bound. */
const triggerMatches = (result: TriggerCreated, input: TriggerCreated) =>
  result.commandId === input.commandId &&
  result.routineId === input.routineId &&
  result.ratePerMinute === input.ratePerMinute &&
  sameFilters(result.filters, input.filters);

const parseTriggerPreview = (
  value: unknown,
  parameters: RoutineTriggerCreatePreviewParameters,
): RoutineTriggerCreatePreviewResult => {
  const result = routineTriggerCreatePreviewResultSchema.parse(value);
  requireMatch(triggerMatches(result, parameters));
  return result;
};

const parseTriggerConfirmation = (
  value: unknown,
  parameters: RoutineTriggerCreateConfirmParameters,
): RoutineTriggerCreateConfirmResult => {
  const result = routineTriggerCreateConfirmResultSchema.parse(value);
  requireMatch(
    result.inputDigest === parameters.inputDigest &&
      result.receipt.commandId === parameters.commandId &&
      triggerMatches(
        { ...result.trigger, commandId: result.commandId },
        parameters,
      ),
  );
  return result;
};

const parseTriggerList = (
  value: unknown,
  parameters: RoutineTriggerListParameters,
): RoutineTriggerListResult => {
  const result = routineTriggerListResultSchema.parse(value);
  requireMatch(
    result.triggers.every(
      (trigger) => trigger.routineId === parameters.routineId,
    ),
  );
  return result;
};

const parseTriggerDisable = (
  value: unknown,
  parameters: RoutineTriggerDisableParameters,
): RoutineTriggerDisableResult => {
  const result = routineTriggerDisableResultSchema.parse(value);
  requireMatch(
    result.trigger.id === parameters.triggerId &&
      result.receipt.commandId === parameters.commandId,
  );
  return result;
};

/** One request: its payload from the parameters, and the check the answer passes against them. */
const query =
  <TError, TParameters, TResult>(
    request: LocalNodeEffectRequester<TError>,
    payload: (parameters: TParameters) => LocalNodeRequestPayload,
    parse: (value: unknown, parameters: TParameters) => TResult,
  ) =>
  (parameters: TParameters, options: LocalNodeRequestOptions) =>
    request(
      payload(parameters),
      { parse: (value) => parse(value, parameters) },
      options,
    );

/** A change reports an unknown outcome instead of failing when the answer never arrives. */
const change =
  <TError, TParameters, TResult>(
    request: LocalNodeEffectRequester<TError>,
    payload: (parameters: TParameters) => LocalNodeRequestPayload,
    parse: (value: unknown, parameters: TParameters) => TResult,
  ) =>
  (parameters: TParameters, options: LocalNodeRequestOptions) =>
    verifiedMutation(
      query(request, payload, parse)(parameters, options),
      options,
    );

/** Each operation's request: the method paired with the parameters it takes. */
const payloadOf = {
  create: (
    parameters: RoutineCreateConfirmParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.create.confirm",
    parameters,
  }),
  createPreview: (
    parameters: RoutineCreatePreviewParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.create.preview",
    parameters,
  }),
  disable: (
    parameters: RoutineDisableConfirmParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.disable.confirm",
    parameters,
  }),
  disablePreview: (
    parameters: RoutineDisablePreviewParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.disable.preview",
    parameters,
  }),
  list: (parameters: RoutineListParameters): LocalNodeRequestPayload => ({
    method: "routine.list",
    parameters,
  }),
  move: (
    parameters: RoutineMoveConfirmParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.move.confirm",
    parameters,
  }),
  movePreview: (
    parameters: RoutineMovePreviewParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.move.preview",
    parameters,
  }),
  pause: (
    parameters: RoutineTransitionParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.pause",
    parameters,
  }),
  resume: (
    parameters: RoutineTransitionParameters,
  ): LocalNodeRequestPayload => ({ method: "routine.resume", parameters }),
  run: (parameters: RoutineRunConfirmParameters): LocalNodeRequestPayload => ({
    method: "routine.run.confirm",
    parameters,
  }),
  runPreview: (
    parameters: RoutineTransitionParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.run.preview",
    parameters,
  }),
  runs: (parameters: RoutineRunsParameters): LocalNodeRequestPayload => ({
    method: "routine.runs",
    parameters,
  }),
  show: (parameters: RoutineShowParameters): LocalNodeRequestPayload => ({
    method: "routine.show",
    parameters,
  }),
  triggerCreate: (
    parameters: RoutineTriggerCreateConfirmParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.trigger.create.confirm",
    parameters,
  }),
  triggerCreatePreview: (
    parameters: RoutineTriggerCreatePreviewParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.trigger.create.preview",
    parameters,
  }),
  triggerDisable: (
    parameters: RoutineTriggerDisableParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.trigger.disable",
    parameters,
  }),
  triggerList: (
    parameters: RoutineTriggerListParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.trigger.list",
    parameters,
  }),
  update: (
    parameters: RoutineUpdateConfirmParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.update.confirm",
    parameters,
  }),
  updatePreview: (
    parameters: RoutineUpdatePreviewParameters,
  ): LocalNodeRequestPayload => ({
    method: "routine.update.preview",
    parameters,
  }),
};

const parseDisable = parseChange(routineDisableConfirmResultSchema);
const parsePause = parseChange(routinePauseResultSchema);
const parseResume = parseChange(routineResumeResultSchema);

/** The inbound trigger operations: a person confirms a trigger and its secret, coordinators read the list. */
const makeTriggerOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<RoutineClient, MaiaClientError | TError>,
  | "confirmRoutineTriggerCreate"
  | "disableRoutineTrigger"
  | "listRoutineTriggers"
  | "previewRoutineTriggerCreate"
> => ({
  confirmRoutineTriggerCreate: change(
    request,
    payloadOf.triggerCreate,
    parseTriggerConfirmation,
  ),
  disableRoutineTrigger: change(
    request,
    payloadOf.triggerDisable,
    parseTriggerDisable,
  ),
  listRoutineTriggers: query(request, payloadOf.triggerList, parseTriggerList),
  previewRoutineTriggerCreate: query(
    request,
    payloadOf.triggerCreatePreview,
    parseTriggerPreview,
  ),
});

/** The in-place changes of a routine's definition: an update and a move, each previewed then confirmed. */
const makeEditOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<RoutineClient, MaiaClientError | TError>,
  | "confirmRoutineMove"
  | "confirmRoutineUpdate"
  | "previewRoutineMove"
  | "previewRoutineUpdate"
> => ({
  confirmRoutineMove: change(request, payloadOf.move, parseMove),
  confirmRoutineUpdate: change(request, payloadOf.update, parseUpdate),
  previewRoutineMove: query(request, payloadOf.movePreview, parseMovePreview),
  previewRoutineUpdate: query(
    request,
    payloadOf.updatePreview,
    parseUpdatePreview,
  ),
});

/** Scheduled Session operations: a person confirms changes; coordinators read. */
export const makeRoutineOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<RoutineClient, MaiaClientError | TError> => ({
  ...makeEditOperations(request),
  ...makeTriggerOperations(request),
  confirmRoutineCreate: change(request, payloadOf.create, parseConfirmation),
  confirmRoutineDisable: change(request, payloadOf.disable, parseDisable),
  confirmRoutineRun: change(request, payloadOf.run, parseRun),
  listRoutineRuns: query(request, payloadOf.runs, parseRuns),
  listRoutines: query(request, payloadOf.list, parseList),
  pauseRoutine: change(request, payloadOf.pause, parsePause),
  previewRoutineCreate: query(request, payloadOf.createPreview, parsePreview),
  previewRoutineDisable: query(
    request,
    payloadOf.disablePreview,
    parseDisablePreview,
  ),
  previewRoutineRun: query(request, payloadOf.runPreview, parseRunPreview),
  resumeRoutine: change(request, payloadOf.resume, parseResume),
  showRoutine: query(request, payloadOf.show, parseShow),
});
