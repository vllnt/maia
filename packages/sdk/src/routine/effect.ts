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
  routinePauseResultSchema,
  routineResumeResultSchema,
  type RoutineRunConfirmParameters,
  type RoutineRunConfirmResult,
  routineRunConfirmResultSchema,
  routineRunPreviewResultSchema,
  type RoutineShowParameters,
  type RoutineShowResult,
  routineShowResultSchema,
  type RoutineTransitionParameters,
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
  "commandId" | "name" | "schedule" | "template"
>;

/** The Node echoes the name, schedule and template it bound. */
const createMatches = (result: Created, input: Created): boolean =>
  result.commandId === input.commandId &&
  result.name === input.name &&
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
  show: (parameters: RoutineShowParameters): LocalNodeRequestPayload => ({
    method: "routine.show",
    parameters,
  }),
};

const parseDisable = parseChange(routineDisableConfirmResultSchema);
const parsePause = parseChange(routinePauseResultSchema);
const parseResume = parseChange(routineResumeResultSchema);

/** Scheduled Session operations: a person confirms changes; coordinators read. */
export const makeRoutineOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<RoutineClient, MaiaClientError | TError> => ({
  confirmRoutineCreate: change(request, payloadOf.create, parseConfirmation),
  confirmRoutineDisable: change(request, payloadOf.disable, parseDisable),
  confirmRoutineRun: change(request, payloadOf.run, parseRun),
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
