import { setup, type StateValue } from "xstate";

const acceptProtocolEvent = (): void => {
  // XState treats an actionless self-transition as inert in Snapshot.can().
  // This marker keeps accepted streaming events machine-owned and observable
  // to the pure transition validator without adding mutable lifecycle state.
};

const launchSentState = "launch-sent";
const startSentState = "start-sent";

export type ProcessHostLifecycleEvent =
  | { readonly type: "cleanup" }
  | { readonly type: "exit" }
  | { readonly type: "fail" }
  | { readonly type: "launch" }
  | { readonly type: "lease" }
  | { readonly type: "output" }
  | { readonly type: "prepared" }
  | { readonly type: "snapshot" }
  | { readonly type: "start" }
  | { readonly type: "started" }
  | { readonly type: "stdinClose" }
  | { readonly type: "stdinData" }
  | { readonly type: "terminalAck" }
  | { readonly type: "terminalClose" }
  | { readonly type: "terminalControl" }
  | { readonly type: "terminate" };

export const processHostLifecycleMachine = setup({
  actions: { acceptProtocolEvent },
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as ProcessHostLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "maia-process-host-protocol",
  initial: "initial",
  states: {
    cleaned: { type: "final" },
    failed: { on: { cleanup: "cleaned" } },
    initial: { on: { launch: launchSentState } },
    [launchSentState]: {
      on: {
        fail: "failed",
        prepared: "prepared",
        terminate: "terminating",
      },
    },
    // The Node grants a lease once, between PREPARED and START.
    leased: {
      on: { fail: "failed", start: startSentState, terminate: "terminating" },
    },
    prepared: {
      on: {
        fail: "failed",
        lease: "leased",
        start: startSentState,
        terminate: "terminating",
      },
    },
    running: {
      initial: "inputOpen",
      on: {
        exit: "#maia-process-host-protocol.terminal",
        fail: "#maia-process-host-protocol.failed",
        output: { actions: "acceptProtocolEvent" },
        snapshot: { actions: "acceptProtocolEvent" },
        terminalAck: { actions: "acceptProtocolEvent" },
        terminalClose: "#maia-process-host-protocol.terminating",
        terminalControl: { actions: "acceptProtocolEvent" },
        terminate: "#maia-process-host-protocol.terminating",
      },
      states: {
        inputClosed: {},
        inputOpen: {
          on: {
            stdinClose: "inputClosed",
            stdinData: { actions: "acceptProtocolEvent" },
          },
        },
      },
    },
    [startSentState]: {
      on: { fail: "failed", started: "running", terminate: "terminating" },
    },
    terminal: {
      on: {
        cleanup: "cleaned",
        terminalAck: { actions: "acceptProtocolEvent" },
      },
    },
    terminating: {
      on: {
        exit: "terminal",
        fail: "failed",
        output: { actions: "acceptProtocolEvent" },
        snapshot: { actions: "acceptProtocolEvent" },
        terminalAck: { actions: "acceptProtocolEvent" },
      },
    },
  },
});

const lifecycleStateValues = [
  "cleaned",
  "failed",
  "initial",
  "launch-sent",
  "leased",
  "prepared",
  "running",
  "start-sent",
  "terminal",
  "terminating",
] as const;

export type ProcessHostLifecycleState = (typeof lifecycleStateValues)[number];

const lifecycleStates = new Set<string>(lifecycleStateValues);

const isLifecycleState = (value: string): value is ProcessHostLifecycleState =>
  lifecycleStates.has(value);

export const describeProcessHostLifecycle = (
  value: StateValue,
): ProcessHostLifecycleState => {
  if (typeof value === "object" && "running" in value) return "running";
  if (typeof value === "string" && isLifecycleState(value)) {
    return value;
  }
  throw new TypeError("The Maia process-host lifecycle is invalid.");
};
