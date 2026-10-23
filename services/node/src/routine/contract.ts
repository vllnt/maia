import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

export type RoutineRequest = Extract<
  LocalNodeRequestPayload,
  { method: `routine.${string}` }
>;
export type RoutineResult = Extract<
  LocalNodeSuccessResult,
  { method: `routine.${string}` }
>;

export const isRoutineRequest = (
  request: LocalNodeRequestPayload,
): request is RoutineRequest => request.method.startsWith("routine.");

const isRoutineResult = (
  result: LocalNodeSuccessResult,
): result is RoutineResult => result.method.startsWith("routine.");

export const parseRoutineRequest = (raw: unknown): RoutineRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isRoutineRequest(value))
    throw new TypeError("Expected a routine request.");
  return value;
};

export const parseRoutineResult = (raw: unknown): RoutineResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (!isRoutineResult(value))
    throw new TypeError("Expected a routine result.");
  return value;
};
