import { initialTransition, setup, type StateValue, transition } from "xstate";

export type BuiltSessionLifecycleState =
  | "awaiting_empty_proof"
  | "boundary_acquiring"
  | "boundary_ready"
  | "cleanup_unknown_fenced"
  | "empty_proven"
  | "exit_observed"
  | "prepared_stopped"
  | "registered_stopped"
  | "rejected_no_target"
  | "requested"
  | "running"
  | "start_requested"
  | "target_preparing"
  | "termination_requested"
  | "validated";

export type BuiltSessionLifecycleEvent =
  | { readonly type: "acquire" }
  | { readonly type: "boundaryReady" }
  | { readonly type: "emptyProven" }
  | { readonly type: "exitObserved" }
  | { readonly type: "fence" }
  | { readonly type: "prepare" }
  | { readonly type: "prepared" }
  | { readonly type: "register" }
  | { readonly type: "reject" }
  | { readonly type: "start" }
  | { readonly type: "started" }
  | { readonly type: "terminate" }
  | { readonly type: "validate" }
  | { readonly type: "waitEmpty" };

const awaitingEmptyProof = "awaiting_empty_proof";
const boundaryAcquiring = "boundary_acquiring";
const boundaryReady = "boundary_ready";
const cleanupUnknownFenced = "cleanup_unknown_fenced";
const emptyProven = "empty_proven";
const exitObserved = "exit_observed";
const preparedStopped = "prepared_stopped";
const registeredStopped = "registered_stopped";
const rejectedNoTarget = "rejected_no_target";
const requested = "requested";
const running = "running";
const startRequested = "start_requested";
const targetPreparing = "target_preparing";
const terminationRequested = "termination_requested";
const validated = "validated";

const lifecycleStateValues = [
  awaitingEmptyProof,
  boundaryAcquiring,
  boundaryReady,
  cleanupUnknownFenced,
  emptyProven,
  exitObserved,
  preparedStopped,
  registeredStopped,
  rejectedNoTarget,
  requested,
  running,
  startRequested,
  targetPreparing,
  terminationRequested,
  validated,
] as const;

const lifecycleStates = new Set<string>(lifecycleStateValues);

const isLifecycleState = (value: string): value is BuiltSessionLifecycleState =>
  lifecycleStates.has(value);

const builtSessionLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as BuiltSessionLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "built-session-execution-authority",
  initial: requested,
  states: {
    [awaitingEmptyProof]: {
      on: { emptyProven: emptyProven, fence: cleanupUnknownFenced },
    },
    [boundaryAcquiring]: {
      on: {
        boundaryReady: boundaryReady,
        fence: cleanupUnknownFenced,
        reject: rejectedNoTarget,
      },
    },
    [boundaryReady]: {
      on: {
        fence: cleanupUnknownFenced,
        prepare: targetPreparing,
        terminate: terminationRequested,
      },
    },
    [cleanupUnknownFenced]: { type: "final" },
    [emptyProven]: { type: "final" },
    [exitObserved]: {
      on: {
        fence: cleanupUnknownFenced,
        terminate: terminationRequested,
      },
    },
    [preparedStopped]: {
      on: {
        fence: cleanupUnknownFenced,
        register: registeredStopped,
        terminate: terminationRequested,
      },
    },
    [registeredStopped]: {
      on: {
        fence: cleanupUnknownFenced,
        start: startRequested,
        terminate: terminationRequested,
      },
    },
    [rejectedNoTarget]: { type: "final" },
    [requested]: {
      on: { reject: rejectedNoTarget, validate: validated },
    },
    [running]: {
      on: {
        exitObserved: exitObserved,
        fence: cleanupUnknownFenced,
        terminate: terminationRequested,
      },
    },
    [startRequested]: {
      on: {
        fence: cleanupUnknownFenced,
        started: running,
        terminate: terminationRequested,
      },
    },
    [targetPreparing]: {
      on: {
        fence: cleanupUnknownFenced,
        prepared: preparedStopped,
        terminate: terminationRequested,
      },
    },
    [terminationRequested]: {
      on: {
        fence: cleanupUnknownFenced,
        waitEmpty: awaitingEmptyProof,
      },
    },
    [validated]: {
      on: {
        acquire: boundaryAcquiring,
        fence: cleanupUnknownFenced,
        reject: rejectedNoTarget,
      },
    },
  },
});

export const describeBuiltSessionLifecycle = (
  value: StateValue,
): BuiltSessionLifecycleState => {
  if (typeof value === "string" && isLifecycleState(value)) return value;
  throw new TypeError("The built-session lifecycle snapshot is invalid.");
};

export const initialBuiltSessionLifecycle = (): BuiltSessionLifecycleState =>
  describeBuiltSessionLifecycle(
    initialTransition(builtSessionLifecycleMachine)[0].value,
  );

export const transitionBuiltSessionLifecycle = (
  state: BuiltSessionLifecycleState,
  event: BuiltSessionLifecycleEvent,
): BuiltSessionLifecycleState | undefined => {
  const snapshot = builtSessionLifecycleMachine.resolveState({
    context: {},
    value: state,
  });
  if (!snapshot.can(event)) return undefined;
  return describeBuiltSessionLifecycle(
    transition(builtSessionLifecycleMachine, snapshot, event)[0].value,
  );
};

export const isBuiltSessionLifecycleFinal = (
  state: BuiltSessionLifecycleState,
): boolean =>
  state === cleanupUnknownFenced ||
  state === emptyProven ||
  state === rejectedNoTarget;
