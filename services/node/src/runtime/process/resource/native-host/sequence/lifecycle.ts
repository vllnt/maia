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

type LifecycleEventType = ProcessHostLifecycleEvent["type"];

export type ProcessHostLifecycleState =
  | "cleaned"
  | "failed"
  | "initial"
  | "launch-sent"
  | "leased"
  | "prepared"
  | "running"
  | "start-sent"
  | "terminal"
  | "terminating";

/**
 * A step of the lifecycle. Running splits by whether the target's input is
 * still open; both steps describe themselves as `running`.
 */
type LifecycleStep =
  | "running-input-closed"
  | "running-input-open"
  | Exclude<ProcessHostLifecycleState, "running">;

type LifecycleStepDefinition = {
  readonly description: ProcessHostLifecycleState;
  readonly on: Partial<Record<LifecycleEventType, LifecycleStep>>;
};

/** What a running target accepts with its input open or closed. */
const runningEvents = {
  exit: "terminal",
  fail: "failed",
  terminalClose: "terminating",
  terminate: "terminating",
} as const satisfies LifecycleStepDefinition["on"];

/**
 * The process-host lifecycle. A streaming event (output, a snapshot, Terminal
 * control or its acknowledgement, input data) keeps its step. The Node grants
 * a lease once, between PREPARED and START.
 */
const lifecycle: Readonly<Record<LifecycleStep, LifecycleStepDefinition>> = {
  cleaned: { description: "cleaned", on: {} },
  failed: { description: "failed", on: { cleanup: "cleaned" } },
  initial: { description: "initial", on: { launch: "launch-sent" } },
  "launch-sent": {
    description: "launch-sent",
    on: { fail: "failed", prepared: "prepared", terminate: "terminating" },
  },
  leased: {
    description: "leased",
    on: { fail: "failed", start: "start-sent", terminate: "terminating" },
  },
  prepared: {
    description: "prepared",
    on: {
      fail: "failed",
      lease: "leased",
      start: "start-sent",
      terminate: "terminating",
    },
  },
  "running-input-closed": {
    description: "running",
    on: {
      ...runningEvents,
      output: "running-input-closed",
      snapshot: "running-input-closed",
      terminalAck: "running-input-closed",
      terminalControl: "running-input-closed",
    },
  },
  "running-input-open": {
    description: "running",
    on: {
      ...runningEvents,
      output: "running-input-open",
      snapshot: "running-input-open",
      stdinClose: "running-input-closed",
      stdinData: "running-input-open",
      terminalAck: "running-input-open",
      terminalControl: "running-input-open",
    },
  },
  "start-sent": {
    description: "start-sent",
    on: {
      fail: "failed",
      started: "running-input-open",
      terminate: "terminating",
    },
  },
  terminal: {
    description: "terminal",
    on: { cleanup: "cleaned", terminalAck: "terminal" },
  },
  terminating: {
    description: "terminating",
    on: {
      exit: "terminal",
      fail: "failed",
      output: "terminating",
      snapshot: "terminating",
      terminalAck: "terminating",
    },
  },
};

/** One lifecycle state and the state each event it accepts leads to. */
export type ProcessHostLifecycleNode = {
  readonly description: ProcessHostLifecycleState;
  readonly transitions: ReadonlyMap<
    LifecycleEventType,
    ProcessHostLifecycleNode
  >;
};

/**
 * Compiles the lifecycle into a graph of plain nodes: the node of the initial
 * state, and from it the node every given event reaches. Each step is one
 * node, so a streaming event that keeps its step leads back to the same node.
 */
export const compileProcessHostLifecycle = (
  events: readonly ProcessHostLifecycleEvent[],
): ProcessHostLifecycleNode => {
  const nodes = new Map<LifecycleStep, ProcessHostLifecycleNode>();
  const visit = (step: LifecycleStep): ProcessHostLifecycleNode => {
    const known = nodes.get(step);
    if (known !== undefined) return known;
    const { description, on } = lifecycle[step];
    const transitions = new Map<LifecycleEventType, ProcessHostLifecycleNode>();
    const node = { description, transitions };
    nodes.set(step, node);
    events.forEach(({ type }) => {
      const next = on[type];
      if (next !== undefined) transitions.set(type, visit(next));
    });
    return node;
  };
  return visit("initial");
};
