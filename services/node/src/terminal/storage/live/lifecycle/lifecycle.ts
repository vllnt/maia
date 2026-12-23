import {
  LIVE_TERMINAL_STATE_CHANGED_EDGES,
  type LiveTerminalState,
} from "@maiaos/protocol";
import { setup, transition } from "xstate";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

type ControllerRequestEvent =
  | { readonly type: "acquire" }
  | { readonly type: "deny" }
  | { readonly type: "ready" };

const controllerRequestMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as ControllerRequestEvent,
  },
}).createMachine({
  context: {},
  id: "live-terminal-controller-request",
  initial: "pending",
  states: {
    acquired: { type: "final" },
    denied: { type: "final" },
    pending: { on: { deny: "denied", ready: "ready" } },
    ready: { on: { acquire: "acquired", deny: "denied" } },
  },
});

type ControllerLeaseEvent =
  | { readonly type: "expire" }
  | { readonly type: "release" }
  | { readonly type: "renew" }
  | { readonly type: "revoke" };

const controllerLeaseMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as ControllerLeaseEvent,
  },
}).createMachine({
  context: {},
  id: "live-terminal-controller-lease",
  initial: "active",
  states: {
    active: {
      on: {
        expire: "expired",
        release: "released",
        renew: "active",
        revoke: "revoked",
      },
    },
    expired: { type: "final" },
    released: { type: "final" },
    revoked: { type: "final" },
  },
});

type TerminalRecoveryEvent =
  { readonly type: "recoverUnknown" } | { readonly type: "targetStartUnknown" };

const terminalRecoveryMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as TerminalRecoveryEvent,
  },
}).createMachine({
  context: {},
  id: "live-terminal-recovery",
  initial: "runningPending",
  states: {
    closingPending: { on: { recoverUnknown: "disconnectedUnknown" } },
    creatingPending: {
      on: { recoverUnknown: "disconnectedUnknown" },
    },
    disconnectedUnknown: { type: "final" },
    ended: { on: { recoverUnknown: "endedOutcomeUnknown" } },
    endedOutcomeUnknown: { type: "final" },
    restartingComplete: {
      on: { targetStartUnknown: "disconnectedUnknown" },
    },
    restartingPending: {
      on: { recoverUnknown: "disconnectedUnknown" },
    },
    runningPending: { on: { recoverUnknown: "disconnectedUnknown" } },
  },
});

type TerminalSessionEvent =
  | { readonly type: "beginClose" }
  | { readonly type: "beginRestart" }
  | { readonly type: "createFailureCleanup" }
  | { readonly type: "disconnect" }
  | { readonly type: "observeExit" }
  | { readonly type: "start" };

const terminalSessionMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as TerminalSessionEvent,
  },
}).createMachine({
  context: {},
  id: "live-terminal-session",
  initial: "creating",
  states: {
    closing: {
      on: { disconnect: "disconnected", observeExit: "exited" },
    },
    creating: {
      on: {
        createFailureCleanup: "exited",
        disconnect: "disconnected",
        start: "running",
      },
    },
    disconnected: { type: "final" },
    exited: { on: { beginRestart: "restarting" } },
    restarting: { on: { disconnect: "disconnected", start: "running" } },
    running: {
      on: {
        beginClose: "closing",
        beginRestart: "restarting",
        disconnect: "disconnected",
        observeExit: "exited",
      },
    },
  },
});

const stateEvent = (target: LiveTerminalState): TerminalSessionEvent => {
  if (target === "disconnected") return { type: "disconnect" };
  if (target === "exited") return { type: "observeExit" };
  if (target === "closing") return { type: "beginClose" };
  if (target === "restarting") return { type: "beginRestart" };
  if (target === "running") return { type: "start" };
  throw illegalTransition();
};

export const transitionLiveTerminalSession = (
  current: LiveTerminalState,
  target: LiveTerminalState,
): LiveTerminalState => {
  const [next] = transition(
    terminalSessionMachine,
    terminalSessionMachine.resolveState({ context: {}, value: current }),
    stateEvent(target),
  );
  if (typeof next.value !== "string" || next.value !== target) {
    throw illegalTransition();
  }
  const sameGenerationEdge = LIVE_TERMINAL_STATE_CHANGED_EDGES.some(
    ([from, to]) => from === current && to === target,
  );
  const restartEdge =
    target === "restarting" ||
    (current === "restarting" && target === "running");
  if (!sameGenerationEdge && !restartEdge) throw illegalTransition();
  return next.value;
};

export const transitionLiveTerminalCreateFailureCleanup = (): "exited" => {
  const [next] = transition(
    terminalSessionMachine,
    terminalSessionMachine.resolveState({ context: {}, value: "creating" }),
    { type: "createFailureCleanup" },
  );
  if (next.value !== "exited") throw illegalTransition();
  return next.value;
};

export type ControllerRequestLifecycleState =
  "acquired" | "denied" | "pending" | "ready";
export type ControllerLeaseLifecycleState =
  "active" | "expired" | "released" | "revoked";

const illegalTransition = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The live Terminal lifecycle transition is no longer legal.",
    true,
  );

export const transitionControllerRequest = (
  current: Exclude<ControllerRequestLifecycleState, "acquired">,
  event: ControllerRequestEvent,
): ControllerRequestLifecycleState => {
  const [next] = transition(
    controllerRequestMachine,
    controllerRequestMachine.resolveState({ context: {}, value: current }),
    event,
  );
  if (typeof next.value !== "string" || next.value === current) {
    throw illegalTransition();
  }
  return next.value;
};

export const transitionControllerLease = (
  current: ControllerLeaseLifecycleState,
  event: ControllerLeaseEvent,
): ControllerLeaseLifecycleState => {
  const [next] = transition(
    controllerLeaseMachine,
    controllerLeaseMachine.resolveState({ context: {}, value: current }),
    event,
  );
  if (
    typeof next.value !== "string" ||
    (next.value === current && event.type !== "renew")
  ) {
    throw illegalTransition();
  }
  return next.value;
};

type RecoverableTerminalProjection = {
  readonly cleanup: {
    readonly state: "known_identity_members_complete" | "pending" | "unknown";
  };
  readonly state:
    | "closing"
    | "creating"
    | "disconnected"
    | "exited"
    | "restarting"
    | "running";
};

type TerminalRecoveryState =
  | "closingPending"
  | "creatingPending"
  | "disconnectedUnknown"
  | "ended"
  | "endedOutcomeUnknown"
  | "restartingComplete"
  | "restartingPending"
  | "runningPending";

const recoveryState = (
  current: RecoverableTerminalProjection,
): TerminalRecoveryState => {
  if (current.state === "disconnected" || current.state === "exited") {
    return "ended";
  }
  if (current.state === "creating" && current.cleanup.state === "pending") {
    return "creatingPending";
  }
  if (current.state === "running" && current.cleanup.state === "pending") {
    return "runningPending";
  }
  if (current.state === "closing" && current.cleanup.state === "pending") {
    return "closingPending";
  }
  if (current.state === "restarting" && current.cleanup.state === "pending") {
    return "restartingPending";
  }
  if (
    current.state === "restarting" &&
    current.cleanup.state === "known_identity_members_complete"
  ) {
    return "restartingComplete";
  }
  throw illegalTransition();
};

/**
 * Where a Terminal goes when a native outcome becomes unknown: a live one
 * disconnects; one its process settlement already ended keeps its state
 * (`endedOutcomeUnknown`) while the mutation settles. A target start of an
 * ended Terminal stays illegal.
 */
export const transitionLiveTerminalRecovery = (
  current: RecoverableTerminalProjection,
  targetStart: boolean,
): "disconnectedUnknown" | "endedOutcomeUnknown" => {
  const currentState = recoveryState(current);
  const event = {
    type: targetStart ? "targetStartUnknown" : "recoverUnknown",
  } as const;
  const [next] = transition(
    terminalRecoveryMachine,
    terminalRecoveryMachine.resolveState({
      context: {},
      value: currentState,
    }),
    event,
  );
  if (
    next.value !== "disconnectedUnknown" &&
    next.value !== "endedOutcomeUnknown"
  ) {
    throw illegalTransition();
  }
  return next.value;
};

export const liveTerminalLifecycleMachines = {
  controllerLease: controllerLeaseMachine,
  controllerRequest: controllerRequestMachine,
  recovery: terminalRecoveryMachine,
  session: terminalSessionMachine,
} as const;
