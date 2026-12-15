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

/** The routine changes the kernel runs: each writes a receipt; a confirmation also spends its preview's proof in that transaction. */
export type RoutineKernelRequest = Extract<
  RoutineRequest,
  {
    readonly method:
      | "routine.disable.confirm"
      | "routine.pause"
      | "routine.resume"
      | "routine.run.confirm"
      | "routine.trigger.create.confirm"
      | "routine.trigger.disable";
  }
>;

/** Who changes a routine: the operator, by actor id; no Session role reaches a routine operation. */
export type RoutineCaller = { readonly actorId: string };

export const isRoutineKernelRequest = (
  request: RoutineRequest,
): request is RoutineKernelRequest =>
  request.method === "routine.disable.confirm" ||
  request.method === "routine.pause" ||
  request.method === "routine.resume" ||
  request.method === "routine.run.confirm" ||
  request.method === "routine.trigger.create.confirm" ||
  request.method === "routine.trigger.disable";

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
