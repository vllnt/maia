import { setup, type StateValue } from "xstate";

export type CodexSessionLifecycleEvent =
  | { readonly type: "claim" }
  | { readonly type: "fail" }
  | { readonly type: "ready" }
  | { readonly type: "recover" }
  | { readonly type: "stop" }
  | { readonly type: "stopped" };

export const codexSessionLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as CodexSessionLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "maia-codex-session",
  initial: "queued",
  states: {
    failed: { type: "final" },
    launching: {
      on: { fail: "failed", ready: "ready", stop: "stopping" },
    },
    queued: {
      on: { claim: "launching", fail: "failed", recover: "recovering" },
    },
    ready: { on: { fail: "failed", stop: "stopping" } },
    recovering: {
      on: { fail: "failed", ready: "ready", stop: "stopping" },
    },
    stopped: { type: "final" },
    stopping: { on: { fail: "failed", stopped: "stopped" } },
  },
});

export const describeCodexSessionLifecycle = (
  value: StateValue,
):
  | "failed"
  | "launching"
  | "queued"
  | "ready"
  | "recovering"
  | "stopped"
  | "stopping" => {
  if (
    value === "failed" ||
    value === "launching" ||
    value === "queued" ||
    value === "ready" ||
    value === "recovering" ||
    value === "stopped" ||
    value === "stopping"
  ) {
    return value;
  }
  throw new TypeError("The Codex session lifecycle snapshot is invalid.");
};
