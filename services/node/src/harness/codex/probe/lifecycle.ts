import { setup, type StateValue } from "xstate";

export type CodexProbeLifecycleEvent =
  | { readonly type: "fail" }
  | { readonly type: "handshakeReady" }
  | { readonly type: "handshakeStart" }
  | { readonly type: "start" }
  | { readonly type: "stop" }
  | { readonly type: "stopped" };

export const codexProbeLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as CodexProbeLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "maia-codex-probe",
  initial: "stopped",
  states: {
    failed: { type: "final" },
    handshaking: {
      on: {
        fail: "failed",
        handshakeReady: "ready",
        stop: "stopping",
      },
    },
    ready: {
      on: {
        fail: "failed",
        stop: "stopping",
      },
    },
    starting: {
      on: {
        fail: "failed",
        handshakeStart: "handshaking",
        stop: "stopping",
      },
    },
    stopped: {
      on: { start: "starting" },
    },
    stopping: {
      on: {
        fail: "failed",
        stopped: "stopped",
      },
    },
  },
});

export const describeCodexProbeLifecycle = (
  value: StateValue,
): "failed" | "handshaking" | "ready" | "starting" | "stopped" | "stopping" => {
  if (
    value === "failed" ||
    value === "handshaking" ||
    value === "ready" ||
    value === "starting" ||
    value === "stopped" ||
    value === "stopping"
  ) {
    return value;
  }
  throw new TypeError("The Codex probe lifecycle snapshot is invalid.");
};
