import { setup, transition } from "xstate";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

type ActiveLifecycleEvent =
  | { readonly type: "fail" }
  | { readonly type: "question.open" }
  | { readonly type: "question.resume" };

const runLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as ActiveLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "orchestration-run",
  initial: "active",
  states: {
    active: { on: { fail: "failed", ["question.open"]: "waiting-question" } },
    failed: { type: "final" },
    ["waiting-question"]: {
      on: { fail: "failed", ["question.resume"]: "active" },
    },
  },
});

const attemptLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as ActiveLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "orchestration-attempt",
  initial: "active",
  states: {
    active: { on: { fail: "failed", ["question.open"]: "waiting-question" } },
    failed: { type: "final" },
    ["waiting-question"]: {
      on: { fail: "failed", ["question.resume"]: "active" },
    },
  },
});

const dispatchLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as ActiveLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "orchestration-dispatch",
  initial: "active",
  states: {
    active: { on: { fail: "failed", ["question.open"]: "waiting-question" } },
    failed: { type: "final" },
    ["waiting-question"]: {
      on: { fail: "failed", ["question.resume"]: "active" },
    },
  },
});

type TaskLifecycleEvent = ActiveLifecycleEvent | { readonly type: "activate" };
const taskLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as TaskLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "orchestration-task",
  initial: "pending",
  states: {
    active: { on: { fail: "failed", ["question.open"]: "waiting-question" } },
    failed: { type: "final" },
    pending: { on: { activate: "active", fail: "failed" } },
    ["waiting-question"]: {
      on: { fail: "failed", ["question.resume"]: "active" },
    },
  },
});

type QuestionLifecycleEvent =
  { readonly type: "cancel" } | { readonly type: "reply" };
const questionLifecycleMachine = setup({
  types: {
    context: {} satisfies Record<string, never>,
    events: {} as QuestionLifecycleEvent,
  },
}).createMachine({
  context: {},
  id: "orchestration-question",
  initial: "open",
  states: {
    answered: { type: "final" },
    cancelled: { type: "final" },
    open: { on: { cancel: "cancelled", reply: "answered" } },
  },
});

const requireChanged = <T extends string>(current: T, next: unknown): T => {
  if (typeof next !== "string" || next === current) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The orchestration lifecycle transition is no longer legal.",
      true,
    );
  }
  return next as T;
};

export type ActiveLifecycleState = "active" | "failed" | "waiting-question";
export type TaskLifecycleState = "pending" | ActiveLifecycleState;
export type QuestionLifecycleState = "answered" | "cancelled" | "open";

const activeTransition = (
  machine:
    | typeof attemptLifecycleMachine
    | typeof dispatchLifecycleMachine
    | typeof runLifecycleMachine,
  current: ActiveLifecycleState,
  event: ActiveLifecycleEvent,
): ActiveLifecycleState => {
  const [next] = transition(
    machine as typeof runLifecycleMachine,
    (machine as typeof runLifecycleMachine).resolveState({
      context: {},
      value: current,
    }),
    event,
  );
  return requireChanged(current, next.value);
};

export const transitionRun = (
  current: ActiveLifecycleState,
  event: ActiveLifecycleEvent,
): ActiveLifecycleState =>
  activeTransition(runLifecycleMachine, current, event);

export const transitionAttempt = (
  current: ActiveLifecycleState,
  event: ActiveLifecycleEvent,
): ActiveLifecycleState =>
  activeTransition(attemptLifecycleMachine, current, event);

export const transitionDispatch = (
  current: ActiveLifecycleState,
  event: ActiveLifecycleEvent,
): ActiveLifecycleState =>
  activeTransition(dispatchLifecycleMachine, current, event);

export const transitionTask = (
  current: TaskLifecycleState,
  event: TaskLifecycleEvent,
): TaskLifecycleState => {
  const [next] = transition(
    taskLifecycleMachine,
    taskLifecycleMachine.resolveState({ context: {}, value: current }),
    event,
  );
  return requireChanged(current, next.value);
};

export const transitionQuestion = (
  current: QuestionLifecycleState,
  event: QuestionLifecycleEvent,
): QuestionLifecycleState => {
  const [next] = transition(
    questionLifecycleMachine,
    questionLifecycleMachine.resolveState({ context: {}, value: current }),
    event,
  );
  return requireChanged(current, next.value);
};

export const orchestrationLifecycleMachines = {
  attempt: attemptLifecycleMachine,
  dispatch: dispatchLifecycleMachine,
  question: questionLifecycleMachine,
  run: runLifecycleMachine,
  task: taskLifecycleMachine,
} as const;
