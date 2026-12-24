import { initialTransition, type SnapshotFrom, transition } from "xstate";

import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  failProcessHostProtocol,
  type ProcessHostCleanupProof,
  type ProcessHostMessage,
  type ProcessHostMessageType,
  processHostMessageType,
  type ProcessHostTargetTriple,
  type ProcessHostTerminalAcknowledgement,
  type ProcessHostTerminalIdentity,
} from "../wire/index.js";

import { isLinuxProcessHostTarget } from "./launch.js";
import {
  describeProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  processHostLifecycleMachine,
  type ProcessHostLifecycleState,
} from "./lifecycle.js";

export type PendingTerminalRequest = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.terminalClose
      | typeof processHostMessageType.terminalResize
      | typeof processHostMessageType.terminalSignal
      | typeof processHostMessageType.terminalWrite;
  }
>;

export const sameTerminalAuthority = (
  left: ProcessHostTerminalIdentity,
  right: ProcessHostTerminalIdentity | undefined,
): boolean =>
  left.terminalId === right?.terminalId &&
  left.generation === right?.generation;

export const sameOptionalTerminalIdentity = (
  left: ProcessHostTerminalIdentity | undefined,
  right: ProcessHostTerminalIdentity | undefined,
): boolean =>
  left === undefined && right === undefined
    ? true
    : left !== undefined &&
      right !== undefined &&
      sameTerminalAuthority(left, right) &&
      left.nativeOperationSequence === right.nativeOperationSequence;

const terminalAcknowledgementMatches = (
  acknowledgement: ProcessHostTerminalAcknowledgement,
  request: PendingTerminalRequest | undefined,
): boolean => {
  if (
    request === undefined ||
    !sameTerminalAuthority(acknowledgement, request.body) ||
    acknowledgement.nativeOperationSequence !==
      request.body.nativeOperationSequence
  ) {
    return false;
  }
  switch (request.type) {
    case processHostMessageType.terminalClose:
      return acknowledgement.operation === "close";
    case processHostMessageType.terminalResize:
      return resizeAcknowledgementMatches(acknowledgement, request);
    case processHostMessageType.terminalSignal:
      return signalAcknowledgementMatches(acknowledgement, request);
    case processHostMessageType.terminalWrite:
      return writeAcknowledgementMatches(acknowledgement, request);
  }
};

export const validTerminalAcknowledgementContext = (
  input: readonly [
    acknowledgement: ProcessHostTerminalAcknowledgement,
    request: PendingTerminalRequest | undefined,
    target: ProcessHostTargetTriple | undefined,
    tier: ProcessContainmentTier | undefined,
  ],
): boolean => {
  const [acknowledgement, request, target, tier] = input;
  return (
    terminalAcknowledgementMatches(acknowledgement, request) &&
    (acknowledgement.operation !== "close" ||
      ((target === "darwin-arm64" || isLinuxProcessHostTarget(target)) &&
        tier === "local_user_interactive_terminal" &&
        acknowledgement.cleanup === "cooperative_known_descendants_absent"))
  );
};

const resizeAcknowledgementMatches = (
  acknowledgement: ProcessHostTerminalAcknowledgement,
  request: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.terminalResize }
  >,
): boolean =>
  acknowledgement.operation === "resize" &&
  acknowledgement.columns === request.body.columns &&
  acknowledgement.rows === request.body.rows;

const signalAcknowledgementMatches = (
  acknowledgement: ProcessHostTerminalAcknowledgement,
  request: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.terminalSignal }
  >,
): boolean =>
  acknowledgement.operation === "signal" &&
  acknowledgement.signal === request.body.signal;

const writeAcknowledgementMatches = (
  acknowledgement: ProcessHostTerminalAcknowledgement,
  request: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.terminalWrite }
  >,
): boolean =>
  acknowledgement.operation === "write" &&
  acknowledgement.inputId === request.body.inputId &&
  acknowledgement.inputSequence === request.body.inputSequence &&
  acknowledgement.byteLength === request.body.byteLength &&
  acknowledgement.acceptedBytes === request.body.byteLength &&
  acknowledgement.sha256 === request.body.sha256;

export const validCleanupProof = (
  proof: ProcessHostCleanupProof,
  target: ProcessHostTargetTriple | undefined,
  tier: ProcessContainmentTier | undefined,
): boolean => {
  if (proof === "cleanup_unknown") return target !== undefined;
  if (target === "darwin-arm64") {
    return tier === "cooperative_multi_pgid" ||
      tier === "cooperative_pi_rpc_conversation" ||
      tier === "local_user_interactive_terminal"
      ? proof === "cooperative_known_descendants_absent"
      : tier === "vouched_runtime" && proof === "cooperative_group_complete";
  }
  if (target === "win32-x64") return proof === "windows_job_empty";
  if (!isLinuxProcessHostTarget(target)) return false;
  return tier === "local_user_interactive_terminal"
    ? proof === "cooperative_known_descendants_absent"
    : proof === "linux_cgroup_empty";
};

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
