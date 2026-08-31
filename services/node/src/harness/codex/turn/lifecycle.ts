import { setup, type StateValue } from "xstate";

export type CodexTurnLifecycleEvent =
  | { readonly type: "complete" }
  | { readonly type: "dispatch" }
  | { readonly type: "fail" }
  | { readonly type: "interrupt" }
  | { readonly type: "start" }
  | { readonly type: "unknown" };

export const codexTurnLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as CodexTurnLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "maia-codex-turn",
  initial: "queued",
  states: {
    completed: { type: "final" },
    dispatching: {
      on: { fail: "failed", start: "running", unknown: "outcomeUnknown" },
    },
    failed: { type: "final" },
    interrupted: { type: "final" },
    outcomeUnknown: { type: "final" },
    queued: { on: { dispatch: "dispatching" } },
    running: {
      on: {
        complete: "completed",
        fail: "failed",
        interrupt: "interrupted",
        unknown: "outcomeUnknown",
      },
    },
  },
});

export const describeCodexTurnLifecycle = (
  value: StateValue,
):
  | "completed"
  | "dispatching"
  | "failed"
  | "interrupted"
  | "outcome-unknown"
  | "queued"
  | "running" => {
  if (value === "outcomeUnknown") return "outcome-unknown";
  if (
    value === "completed" ||
    value === "dispatching" ||
    value === "failed" ||
    value === "interrupted" ||
    value === "queued" ||
    value === "running"
  ) {
    return value;
  }
  throw new TypeError("The Codex turn lifecycle snapshot is invalid.");
};
