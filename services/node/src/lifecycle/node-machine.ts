import { setup, type StateValue } from "xstate";

export type NodeLifecycleEvent =
  | { readonly type: "fail" }
  | { readonly type: "force" }
  | { readonly type: "ready" }
  | { readonly type: "start" }
  | { readonly type: "stop" }
  | { readonly type: "stopped" };

export const nodeLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as NodeLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "maia-node",
  initial: "stopped",
  states: {
    draining: {
      initial: "graceful",
      on: {
        fail: "failed",
        stopped: "stopped",
      },
      states: {
        forced: {},
        graceful: {
          on: {
            force: "forced",
          },
        },
      },
    },
    failed: {
      type: "final",
    },
    ready: {
      on: {
        fail: "failed",
        stop: "draining",
      },
    },
    starting: {
      on: {
        fail: "failed",
        ready: "ready",
        stop: "draining",
      },
    },
    stopped: {
      on: {
        start: "starting",
      },
    },
  },
});

export const describeNodeLifecycle = (
  value: StateValue,
): "draining" | "failed" | "ready" | "starting" | "stopped" => {
  if (typeof value === "string") {
    if (
      value === "failed" ||
      value === "ready" ||
      value === "starting" ||
      value === "stopped"
    ) {
      return value;
    }
  } else if ("draining" in value) {
    return "draining";
  }

  throw new TypeError("The node lifecycle snapshot is invalid.");
};
