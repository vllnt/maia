import {
  routineDisableConfirmParametersSchema,
  routineRunConfirmParametersSchema,
  type RoutineTemplate,
  routineTransitionParametersSchema,
  type RoutineTrigger,
  type RoutineTriggerCallOutcome,
  routineTriggerCreateConfirmParametersSchema,
  routineTriggerDisableParametersSchema,
  type RuntimeSchema,
} from "@maiaos/protocol";
import { Clock, Effect, type Semaphore } from "effect";

import {
  kernelCall,
  type KernelCommand,
  type KernelOperation,
} from "../kernel/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWrite,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";
import { storeConnection } from "../storage/transaction/index.js";

import {
  isRoutineKernelRequest,
  parseRoutineRequest,
  type RoutineCaller,
  type RoutineKernelRequest,
  type RoutineRequest,
  type RoutineResult,
} from "./contract.js";
import {
  attachFireSession,
  claimDueFires,
  type ClaimedFire,
  type DueClaims,
  failStaleLaunches,
  type FinishedFireSession,
  finishedFireSessions,
  type FireSettlement,
  judgeClaimedFire,
  type Judgement,
  type PrecheckWorkspace,
  readPrecheckWorkspace,
  settleFire,
} from "./fires.js";
import type { NodeConnection } from "./record.js";
import {
  applyRoutineCommand,
  executeRoutineStoreRequest,
  fireExecutor,
  replayRoutineCommand,
  requireRoutineCreate,
  spendRoutineConfirmation,
  templateExecutor,
} from "./store.js";
import { findTrigger } from "./trigger.js";
import { type RecordedTriggerCall, recordTriggerCall } from "./trigger-call.js";

type KernelRequest<TMethod extends RoutineKernelRequest["method"]> = Extract<
  RoutineKernelRequest,
  { readonly method: TMethod }
>;

/** A routine change as the kernel runs it. */
export type RoutineKernelOperation<
  TMethod extends RoutineKernelRequest["method"],
> = KernelOperation<
  RoutineCaller,
  KernelRequest<TMethod>["parameters"],
  RoutineResult
>;

export type RoutineDatabaseOperations = {
  /** Records the Session a launching fire created, before that Session starts. */
  readonly attachRoutineFireSession: (input: {
    readonly fireId: string;
    readonly sessionId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  /** Runs the checks of a routine create and keeps nothing: no preview, no row. */
  readonly checkRoutineCreate: (
    input: Parameters<typeof requireRoutineCreate>[1],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Claims the fires due now: each due cron routine moves to its next slot, each event routine reads the journal up to its head; one routine's failure leaves the rest claimed. */
  readonly claimDueRoutineFires: (
    limit: number,
  ) => Effect.Effect<DueClaims, NodeRuntimeError>;
  /** The one disable confirmation path, through the kernel. */
  readonly confirmRoutineDisable: RoutineKernelOperation<"routine.disable.confirm">;
  /** The one run confirmation path, through the kernel. */
  readonly confirmRoutineRun: RoutineKernelOperation<"routine.run.confirm">;
  /** The one trigger create confirmation path, through the kernel. */
  readonly confirmRoutineTriggerCreate: RoutineKernelOperation<"routine.trigger.create.confirm">;
  /** The one trigger disable path, through the kernel. */
  readonly disableRoutineTrigger: RoutineKernelOperation<"routine.trigger.disable">;
  /** `precheckDigest` is the digest of a create's precheck script files, read before the request; a kernel change runs through the kernel. */
  readonly executeRoutineRequest: (
    actorId: string,
    request: RoutineRequest,
    read?: { readonly precheckDigest?: string },
  ) => Effect.Effect<RoutineResult, NodeRuntimeError>;
  /** A launch cannot outlive its process: marks leftover launching fires unknown. */
  readonly failStaleRoutineLaunches: () => Effect.Effect<
    number,
    NodeRuntimeError
  >;
  /** The live Sessions of settled fires that nothing uses any more. */
  readonly finishedRoutineSessions: (
    limit: number,
  ) => Effect.Effect<readonly FinishedFireSession[], NodeRuntimeError>;
  /** The executor a fire of the template would launch: its Agent's harness, else as `templateExecutor` reads it. */
  readonly fireExecutor: (
    template: RoutineTemplate,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** Judges a claimed fire again now, before each launch attempt. */
  readonly judgeRoutineFire: (
    fire: ClaimedFire,
  ) => Effect.Effect<Judgement, NodeRuntimeError>;
  /** The one pause path, through the kernel. */
  readonly pauseRoutine: RoutineKernelOperation<"routine.pause">;
  /** The Workspace checkout a Project's routine precheck runs in. */
  readonly readPrecheckWorkspace: (
    projectId: string,
  ) => Effect.Effect<PrecheckWorkspace, NodeRuntimeError>;
  /** The trigger a signed call names, or nothing; the ingress reads it before it checks the signature. */
  readonly readRoutineTrigger: (
    triggerId: string,
  ) => Effect.Effect<RoutineTrigger | undefined, NodeRuntimeError>;
  /** Records one authenticated call and its fire in one transaction, or refuses and writes nothing. */
  readonly recordRoutineTriggerCall: (
    call: RecordedTriggerCall,
  ) => Effect.Effect<RoutineTriggerCallOutcome, NodeRuntimeError>;
  /** The one resume path, through the kernel. */
  readonly resumeRoutine: RoutineKernelOperation<"routine.resume">;
  readonly settleRoutineFire: (
    fireId: string,
    settlement: FireSettlement,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The executor a template's Connection would run, or nothing when the template names no live Connection. */
  readonly templateExecutor: (
    template: RoutineTemplate,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

/** The checks of a routine create, at the Node's clock, with no preview kept. */
const checkCreate =
  (database: NodeConnection): RoutineDatabaseOperations["checkRoutineCreate"] =>
  (input) =>
    Effect.flatMap(Clock.currentTimeMillis, (millis) =>
      wrapStoreRead(() => {
        requireRoutineCreate(
          { database, now: new Date(millis).toISOString() },
          input,
        );
      }),
    );

const readOperations = (
  database: NodeConnection,
): Pick<
  RoutineDatabaseOperations,
  | "checkRoutineCreate"
  | "finishedRoutineSessions"
  | "fireExecutor"
  | "judgeRoutineFire"
  | "readPrecheckWorkspace"
  | "readRoutineTrigger"
  | "templateExecutor"
> => ({
  checkRoutineCreate: checkCreate(database),
  finishedRoutineSessions: (limit) =>
    wrapStoreRead(() => finishedFireSessions(storeConnection(database), limit)),
  fireExecutor: (template) =>
    wrapStoreRead(() => fireExecutor(database, template)),
  judgeRoutineFire: (fire) =>
    wrapStoreRead(() => judgeClaimedFire(database, fire)),
  readPrecheckWorkspace: (projectId) =>
    wrapStoreRead(() => readPrecheckWorkspace(database, projectId)),
  readRoutineTrigger: (triggerId) =>
    wrapStoreRead(() => findTrigger(storeConnection(database), triggerId)),
  templateExecutor: (template) =>
    wrapStoreRead(() => templateExecutor(database, template)),
});

/** A routine change the kernel runs: its method, schema and request; a confirmation spends its preview's proof after the lookup misses. */
type RoutineChange<TMethod extends RoutineKernelRequest["method"]> = {
  readonly confirms?: true;
  readonly method: TMethod;
  readonly parameters: RuntimeSchema<KernelRequest<TMethod>["parameters"]>;
  readonly request: (
    parameters: KernelRequest<TMethod>["parameters"],
  ) => KernelRequest<TMethod>;
};

/** The change's command inside the kernel's transaction, at its context. */
const commandOf = <TMethod extends RoutineKernelRequest["method"]>(
  context: Parameters<typeof applyRoutineCommand>[0],
  { confirms, request }: RoutineChange<TMethod>,
): KernelCommand<KernelRequest<TMethod>["parameters"], RoutineResult> => ({
  apply: (decoded) => applyRoutineCommand(context, request(decoded)),
  replay: (decoded) => replayRoutineCommand(context, request(decoded)),
  ...(confirms === undefined
    ? {}
    : {
        verify: (decoded) => {
          spendRoutineConfirmation(context, request(decoded));
        },
      }),
});

/**
 * One routine change for the kernel. The operator alone reaches a routine
 * operation, and the kernel's caller check adds nothing; the lookup, the
 * spend of a confirmation's proof and the change share one immediate
 * transaction, whose clock reads after the writer lock.
 */
const kernelOperationWith = <TMethod extends RoutineKernelRequest["method"]>(
  database: NodeConnection,
  semaphore: Semaphore.Semaphore,
  change: RoutineChange<TMethod>,
): RoutineKernelOperation<TMethod> => ({
  authorize: () => Effect.void,
  method: change.method,
  parameters: change.parameters,
  transact: (caller, body) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      storeConnection(database).inImmediateTransaction(() =>
        body(commandOf({ ...caller, database, now: sampleNow() }, change)),
      ),
    ),
  ...(change.confirms === undefined
    ? {}
    : { verify: "in-transaction" as const }),
});

const INVALID_REQUEST = "The routine request is invalid.";

/** The whole kernel request decodes strictly, before the kernel and its writer lock. */
const decodeKernelRequest = (request: RoutineKernelRequest) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(error, "frame_invalid", INVALID_REQUEST),
    try: () => {
      const parsed = parseRoutineRequest(request);
      if (isRoutineKernelRequest(parsed)) return parsed;
      throw makeNodeRuntimeError("frame_invalid", INVALID_REQUEST);
    },
  });

type RoutineKernel = Pick<
  RoutineDatabaseOperations,
  | "confirmRoutineDisable"
  | "confirmRoutineRun"
  | "confirmRoutineTriggerCreate"
  | "disableRoutineTrigger"
  | "pauseRoutine"
  | "resumeRoutine"
>;

/** Runs a kernel change for the operator `actorId`. */
const callKernel = (
  kernel: RoutineKernel,
  actorId: string,
  request: RoutineKernelRequest,
): Effect.Effect<RoutineResult, NodeRuntimeError> => {
  const call = {
    authenticate: Effect.succeed({ actorId }),
    input: request.parameters,
  };
  switch (request.method) {
    case "routine.disable.confirm":
      return kernelCall(kernel.confirmRoutineDisable, call);
    case "routine.run.confirm":
      return kernelCall(kernel.confirmRoutineRun, call);
    case "routine.trigger.create.confirm":
      return kernelCall(kernel.confirmRoutineTriggerCreate, call);
    case "routine.pause":
      return kernelCall(kernel.pauseRoutine, call);
    case "routine.resume":
      return kernelCall(kernel.resumeRoutine, call);
    case "routine.trigger.disable":
      return kernelCall(kernel.disableRoutineTrigger, call);
  }
};

/** A kernel change runs through the kernel; every other request keeps the store path. */
const executeWith =
  (
    database: NodeConnection,
    semaphore: Semaphore.Semaphore,
    kernel: RoutineKernel,
  ): RoutineDatabaseOperations["executeRoutineRequest"] =>
  (actorId, request, read) =>
    isRoutineKernelRequest(request)
      ? Effect.flatMap(decodeKernelRequest(request), (decoded) =>
          callKernel(kernel, actorId, decoded),
        )
      : wrapStoreWrite(semaphore, Effect.void, (now) =>
          executeRoutineStoreRequest(
            { actorId, database, now, ...read },
            request,
          ),
        );

type WriteOperations = Pick<
  RoutineDatabaseOperations,
  | "attachRoutineFireSession"
  | "claimDueRoutineFires"
  | "failStaleRoutineLaunches"
  | "recordRoutineTriggerCall"
  | "settleRoutineFire"
>;

/** The Node's own routine writes: fire claims, launches and settlements, and signed trigger calls. */
const writeOperations = (
  database: NodeConnection,
  semaphore: Semaphore.Semaphore,
): WriteOperations => ({
  attachRoutineFireSession: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      attachFireSession(storeConnection(database), input, now);
    }),
  claimDueRoutineFires: (limit) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      claimDueFires(database, now, limit),
    ),
  failStaleRoutineLaunches: () =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      failStaleLaunches(storeConnection(database), now),
    ),
  recordRoutineTriggerCall: (call) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      recordTriggerCall({ database, now }, call),
    ),
  settleRoutineFire: (fireId, settlement) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      settleFire(storeConnection(database), { fireId, now, settlement });
    }),
});

/** The disable and run confirmations through the kernel, each spending its preview's proof in its transaction. */
const confirmationsWith = (
  database: NodeConnection,
  semaphore: Semaphore.Semaphore,
): Pick<RoutineKernel, "confirmRoutineDisable" | "confirmRoutineRun"> => ({
  confirmRoutineDisable: kernelOperationWith(database, semaphore, {
    confirms: true,
    method: "routine.disable.confirm",
    parameters: routineDisableConfirmParametersSchema,
    request: (parameters) => ({
      method: "routine.disable.confirm",
      parameters,
    }),
  }),
  confirmRoutineRun: kernelOperationWith(database, semaphore, {
    confirms: true,
    method: "routine.run.confirm",
    parameters: routineRunConfirmParametersSchema,
    request: (parameters) => ({ method: "routine.run.confirm", parameters }),
  }),
});

/** A trigger's create confirmation, spending its preview's proof in its transaction, and its disable, each through the kernel. */
const triggersWith = (
  database: NodeConnection,
  semaphore: Semaphore.Semaphore,
): Pick<
  RoutineKernel,
  "confirmRoutineTriggerCreate" | "disableRoutineTrigger"
> => ({
  confirmRoutineTriggerCreate: kernelOperationWith(database, semaphore, {
    confirms: true,
    method: "routine.trigger.create.confirm",
    parameters: routineTriggerCreateConfirmParametersSchema,
    request: (parameters) => ({
      method: "routine.trigger.create.confirm",
      parameters,
    }),
  }),
  disableRoutineTrigger: kernelOperationWith(database, semaphore, {
    method: "routine.trigger.disable",
    parameters: routineTriggerDisableParametersSchema,
    request: (parameters) => ({
      method: "routine.trigger.disable",
      parameters,
    }),
  }),
});

/** The confirmations, the pause, the resume and the trigger disable, each through the kernel. */
const kernelWith = (
  database: NodeConnection,
  semaphore: Semaphore.Semaphore,
): RoutineKernel => ({
  ...confirmationsWith(database, semaphore),
  ...triggersWith(database, semaphore),
  pauseRoutine: kernelOperationWith(database, semaphore, {
    method: "routine.pause",
    parameters: routineTransitionParametersSchema,
    request: (parameters) => ({ method: "routine.pause", parameters }),
  }),
  resumeRoutine: kernelOperationWith(database, semaphore, {
    method: "routine.resume",
    parameters: routineTransitionParametersSchema,
    request: (parameters) => ({ method: "routine.resume", parameters }),
  }),
});

/** Routine writes share the Node's single writer, so the next claim reads each committed pause. */
export const makeRoutineDatabaseOperations = (
  database: NodeConnection,
  semaphore: Semaphore.Semaphore,
): RoutineDatabaseOperations => {
  const kernel = kernelWith(database, semaphore);
  return {
    ...kernel,
    ...writeOperations(database, semaphore),
    executeRoutineRequest: executeWith(database, semaphore, kernel),
    ...readOperations(database),
  };
};
