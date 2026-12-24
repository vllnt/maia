import { initialTransition, type SnapshotFrom, transition } from "xstate";

import {
  failProcessHostProtocol,
  type ProcessHostMessageType,
  processHostMessageType,
} from "../wire/index.js";

import {
  describeProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  processHostLifecycleMachine,
  type ProcessHostLifecycleState,
} from "./lifecycle.js";

const lifecycleEvents = new Map<
  ProcessHostMessageType,
  ProcessHostLifecycleEvent
>([
  [processHostMessageType.cleanup, { type: "cleanup" }],
  [processHostMessageType.exit, { type: "exit" }],
  [processHostMessageType.failed, { type: "fail" }],
  [processHostMessageType.launch, { type: "launch" }],
  [processHostMessageType.lease, { type: "lease" }],
  [processHostMessageType.prepared, { type: "prepared" }],
  [processHostMessageType.snapshot, { type: "snapshot" }],
  [processHostMessageType.start, { type: "start" }],
  [processHostMessageType.started, { type: "started" }],
  [processHostMessageType.stderrData, { type: "output" }],
  [processHostMessageType.stdinClose, { type: "stdinClose" }],
  [processHostMessageType.stdinData, { type: "stdinData" }],
  [processHostMessageType.stdoutData, { type: "output" }],
  [processHostMessageType.terminalAcknowledged, { type: "terminalAck" }],
  [processHostMessageType.terminalClose, { type: "terminalClose" }],
  [processHostMessageType.terminalResize, { type: "terminalControl" }],
  [processHostMessageType.terminalSignal, { type: "terminalControl" }],
  [processHostMessageType.terminalWrite, { type: "terminalControl" }],
  [processHostMessageType.terminate, { type: "terminate" }],
]);

export type CompiledProcessHostLifecycleKey = string & {
  readonly compiledProcessHostLifecycleKey: unique symbol;
};

type CompiledProcessHostLifecycleState = {
  readonly description: ProcessHostLifecycleState;
  readonly transitions: ReadonlyMap<
    ProcessHostLifecycleEvent["type"],
    CompiledProcessHostLifecycleKey
  >;
};

const lifecycleKey = (
  snapshot: SnapshotFrom<typeof processHostLifecycleMachine>,
): CompiledProcessHostLifecycleKey =>
  JSON.stringify(snapshot.value) as CompiledProcessHostLifecycleKey;

type LifecycleSnapshot = SnapshotFrom<typeof processHostLifecycleMachine>;

type CompiledLifecycleTransition = {
  readonly eventType: ProcessHostLifecycleEvent["type"];
  readonly key: CompiledProcessHostLifecycleKey;
  readonly snapshot: LifecycleSnapshot;
};

const compileLifecycleTransitions = (
  snapshot: LifecycleSnapshot,
  events: readonly ProcessHostLifecycleEvent[],
): readonly CompiledLifecycleTransition[] =>
  events.flatMap((event) => {
    if (!snapshot.can(event)) return [];
    const [nextSnapshot] = transition(
      processHostLifecycleMachine,
      snapshot,
      event,
    );
    return [
      {
        eventType: event.type,
        key: lifecycleKey(nextSnapshot),
        snapshot: nextSnapshot,
      },
    ];
  });

const discoverLifecycleSnapshots = (
  transitions: readonly CompiledLifecycleTransition[],
  discovered: Set<CompiledProcessHostLifecycleKey>,
): readonly LifecycleSnapshot[] =>
  transitions.flatMap(({ key, snapshot }) => {
    if (discovered.has(key)) return [];
    discovered.add(key);
    return [snapshot];
  });

type LifecycleCompiler = {
  readonly discovered: Set<CompiledProcessHostLifecycleKey>;
  readonly events: readonly ProcessHostLifecycleEvent[];
  readonly states: Map<
    CompiledProcessHostLifecycleKey,
    CompiledProcessHostLifecycleState
  >;
};

const compilePendingLifecycleSnapshots = (
  pending: readonly LifecycleSnapshot[],
  compiler: LifecycleCompiler,
): void => {
  const [snapshot, ...remaining] = pending;
  if (snapshot === undefined) return;
  const compiled = compileLifecycleTransitions(snapshot, compiler.events);
  const fresh = discoverLifecycleSnapshots(compiled, compiler.discovered);
  compiler.states.set(lifecycleKey(snapshot), {
    description: describeProcessHostLifecycle(snapshot.value),
    transitions: new Map(
      compiled.map(({ eventType, key }) => [eventType, key]),
    ),
  });
  compilePendingLifecycleSnapshots([...remaining, ...fresh], compiler);
};

const compileProcessHostLifecycle = (): {
  readonly initial: CompiledProcessHostLifecycleKey;
  readonly states: ReadonlyMap<
    CompiledProcessHostLifecycleKey,
    CompiledProcessHostLifecycleState
  >;
} => {
  const [initialSnapshot] = initialTransition(processHostLifecycleMachine);
  const initial = lifecycleKey(initialSnapshot);
  const discovered = new Set<CompiledProcessHostLifecycleKey>([initial]);
  const states = new Map<
    CompiledProcessHostLifecycleKey,
    CompiledProcessHostLifecycleState
  >();
  const events = [
    ...new Map(
      [...lifecycleEvents.values()].map(
        (event) => [event.type, event] as const,
      ),
    ).values(),
  ];
  compilePendingLifecycleSnapshots([initialSnapshot], {
    discovered,
    events,
    states,
  });
  return { initial, states };
};

export const compiledProcessHostLifecycle = compileProcessHostLifecycle();

export const compiledLifecycleState = (
  key: CompiledProcessHostLifecycleKey,
): CompiledProcessHostLifecycleState => {
  const state = compiledProcessHostLifecycle.states.get(key);
  if (state === undefined) {
    throw new TypeError("The compiled process-host lifecycle is invalid.");
  }
  return state;
};

/** Where a launch that already started ends up: the lifecycle's `running`. */
export const runningLifecycle = (): CompiledProcessHostLifecycleKey =>
  (["launch", "prepared", "start", "started"] as const).reduce((key, type) => {
    const next = compiledLifecycleState(key).transitions.get(type);
    if (next === undefined) throw failProcessHostProtocol("order_invalid");
    return next;
  }, compiledProcessHostLifecycle.initial);

export const lifecycleEvent = (
  type: ProcessHostMessageType,
): ProcessHostLifecycleEvent => {
  const event = lifecycleEvents.get(type);
  if (event === undefined) throw failProcessHostProtocol("message_invalid");
  return event;
};
