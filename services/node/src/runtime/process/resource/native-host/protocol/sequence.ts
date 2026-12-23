import { initialTransition, type SnapshotFrom, transition } from "xstate";

import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  PROCESS_HOST_MAX_CONTROL_MESSAGES,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostCleanupProof,
  type ProcessHostFrame,
  type ProcessHostMessage,
  type ProcessHostMessageType,
  processHostMessageType,
  type ProcessHostSnapshotPayload,
  type ProcessHostTargetTriple,
  type ProcessHostTerminalAcknowledgement,
  type ProcessHostTerminalIdentity,
} from "../wire/index.js";
import {
  copyBoundedProcessHostBytes,
  decodeOwnedProcessHostFrame,
  decodeOwnedProcessHostFrameOfType,
  decodeProcessHostFrame,
  failProcessHostProtocol,
  processHostBytesEqual,
} from "../wire/index.js";

import {
  isLinuxProcessHostTarget,
  maximumProcessHostDataChunkBytes,
} from "./launch.js";
import {
  describeProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  processHostLifecycleMachine,
  type ProcessHostLifecycleState,
} from "./lifecycle.js";
import {
  decodeOwnedProcessHostFrameMessage,
  decodeProcessHostFrameMessage,
  makeProcessHostPreparedReceipt,
} from "./message.js";
import {
  decodeStoredProcessHostSnapshotPayload,
  validateEncodedProcessHostSnapshotPayload,
} from "./snapshot.js";

const streamMessageTypes = new Set<ProcessHostMessageType>([
  processHostMessageType.snapshot,
  processHostMessageType.stderrData,
  processHostMessageType.stdinData,
  processHostMessageType.stdoutData,
  processHostMessageType.terminalWrite,
]);

const maximumTerminalOperationSequence = 2_147_483_647;

type PendingTerminalRequest = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.terminalClose
      | typeof processHostMessageType.terminalResize
      | typeof processHostMessageType.terminalSignal
      | typeof processHostMessageType.terminalWrite;
  }
>;

/** Stateful order, direction, nonce, receipt and capability validator. */
export class ProcessHostProtocolSequence {
  #capabilityBitmap?: bigint;
  #controlMessages = 0;
  #lifecycle: CompiledProcessHostLifecycleKey;
  readonly #nonce: Buffer;
  #preparedReceipt?: Buffer;
  #preparedTarget?: ProcessHostTargetTriple;
  #pendingTerminalRequest?: PendingTerminalRequest;
  #selectedTier?: ProcessContainmentTier;
  #terminalIdentity?: ProcessHostTerminalIdentity;

  constructor(nonce: Uint8Array) {
    this.#nonce = copyBoundedProcessHostBytes(
      nonce,
      PROCESS_HOST_NONCE_BYTES,
      PROCESS_HOST_NONCE_BYTES,
    );
    this.#lifecycle = compiledProcessHostLifecycle.initial;
  }

  /**
   * The sequence of a connection that attached to a helper already running,
   * after an earlier Node launched it. The lifecycle starts in `running`, and
   * the bindings the earlier launch fixed (capability, tier, target and the
   * Terminal's last operation) are what every later frame must match.
   */
  static adopted(input: {
    readonly capabilityBitmap: bigint;
    readonly nonce: Uint8Array;
    readonly selectedTier: ProcessContainmentTier;
    readonly targetTriple: ProcessHostTargetTriple;
    readonly terminal: ProcessHostTerminalIdentity;
  }): ProcessHostProtocolSequence {
    const sequence = new ProcessHostProtocolSequence(input.nonce);
    sequence.#lifecycle = runningLifecycle();
    sequence.#capabilityBitmap = input.capabilityBitmap;
    sequence.#preparedTarget = input.targetTriple;
    sequence.#selectedTier = input.selectedTier;
    sequence.#terminalIdentity = input.terminal;
    return sequence;
  }

  get state(): ProcessHostLifecycleState {
    return compiledLifecycleState(this.#lifecycle).description;
  }

  can(type: ProcessHostMessageType): boolean {
    return compiledLifecycleState(this.#lifecycle).transitions.has(
      lifecycleEvent(type).type,
    );
  }

  accept(input: Uint8Array): ProcessHostMessage {
    return this.#acceptFrame(
      decodeProcessHostFrame(input),
      decodeProcessHostFrameMessage,
    );
  }

  acceptOwned(input: Buffer): ProcessHostMessage {
    return this.#acceptFrame(
      decodeOwnedProcessHostFrame(input),
      decodeOwnedProcessHostFrameMessage,
    );
  }

  acceptOwnedSnapshot(input: Buffer): ProcessHostSnapshotPayload {
    return decodeStoredProcessHostSnapshotPayload(
      this.acceptOwnedSnapshotPayload(input),
    );
  }

  acceptOwnedSnapshotPayload(input: Buffer): Buffer {
    const frame = decodeOwnedProcessHostFrameOfType(
      input,
      processHostMessageType.snapshot,
    );
    if (!Buffer.isBuffer(frame.payload)) {
      throw failProcessHostProtocol("frame_invalid");
    }
    const capabilityBitmap = validateEncodedProcessHostSnapshotPayload(
      frame.payload,
    );
    if (!processHostBytesEqual(frame.nonce, this.#nonce)) {
      throw failProcessHostProtocol("nonce_invalid");
    }
    if (capabilityBitmap !== this.#capabilityBitmap) {
      throw failProcessHostProtocol("capability_invalid");
    }
    this.#advanceSnapshot();
    return frame.payload;
  }

  #acceptFrame(
    frame: ProcessHostFrame,
    decodeMessage: (frame: ProcessHostFrame) => ProcessHostMessage,
  ): ProcessHostMessage {
    const message = decodeMessage(frame);
    if (!processHostBytesEqual(frame.nonce, this.#nonce)) {
      throw failProcessHostProtocol("nonce_invalid");
    }
    if (!streamMessageTypes.has(message.type)) {
      this.#controlMessages += 1;
      if (this.#controlMessages > PROCESS_HOST_MAX_CONTROL_MESSAGES) {
        throw failProcessHostProtocol("frame_limit");
      }
    }
    this.#validateBinding(message);
    this.#advance(message);
    this.#recordBinding(frame, message);
    return message;
  }

  #advance(message: ProcessHostMessage): void {
    const event = lifecycleEvent(message.type);
    const next = compiledLifecycleState(this.#lifecycle).transitions.get(
      event.type,
    );
    if (next === undefined) throw failProcessHostProtocol("order_invalid");
    this.#lifecycle = next;
  }

  #advanceSnapshot(): void {
    const next = compiledLifecycleState(this.#lifecycle).transitions.get(
      "snapshot",
    );
    if (next === undefined) throw failProcessHostProtocol("order_invalid");
    this.#lifecycle = next;
  }

  #recordBinding(frame: ProcessHostFrame, message: ProcessHostMessage): void {
    if (message.type === processHostMessageType.launch) {
      this.#preparedReceipt = makeProcessHostPreparedReceipt(
        frame.nonce,
        frame.payload,
      );
      this.#preparedTarget = message.body.targetTriple;
      this.#selectedTier = message.body.selectedTier;
      this.#terminalIdentity = message.body.interactiveTerminal;
    }
    if (message.type === processHostMessageType.prepared) {
      this.#capabilityBitmap = message.body.capabilityBitmap;
    }
    if (
      message.type === processHostMessageType.terminalClose ||
      message.type === processHostMessageType.terminalResize ||
      message.type === processHostMessageType.terminalSignal ||
      message.type === processHostMessageType.terminalWrite
    ) {
      this.#pendingTerminalRequest = message;
      this.#terminalIdentity = message.body;
    }
    if (message.type === processHostMessageType.terminalAcknowledged) {
      this.#pendingTerminalRequest = undefined;
    }
  }

  #validateBinding(message: ProcessHostMessage): void {
    this.#validatePreparationBinding(message);
    this.#validateLifecycleBinding(message);
    this.#validateOutputBinding(message);
    this.#validateTerminalBinding(message);
  }

  #validateOutputBinding(message: ProcessHostMessage): void {
    if (
      (message.type === processHostMessageType.stderrData ||
        message.type === processHostMessageType.stdoutData) &&
      message.body.byteLength >
        maximumProcessHostDataChunkBytes(this.#selectedTier)
    ) {
      throw failProcessHostProtocol("message_invalid");
    }
  }

  #validatePreparationBinding(message: ProcessHostMessage): void {
    if (
      message.type === processHostMessageType.prepared &&
      (this.#preparedReceipt === undefined ||
        !processHostBytesEqual(message.body.receipt, this.#preparedReceipt) ||
        message.body.targetTriple !== this.#preparedTarget ||
        message.body.selectedTier !== this.#selectedTier)
    ) {
      throw failProcessHostProtocol("receipt_invalid");
    }
    if (
      message.type === processHostMessageType.snapshot &&
      message.body.capabilityBitmap !== this.#capabilityBitmap
    ) {
      throw failProcessHostProtocol("capability_invalid");
    }
  }

  #validateLifecycleBinding(message: ProcessHostMessage): void {
    if (
      message.type === processHostMessageType.cleanup &&
      !validCleanupProof(message.body, this.#preparedTarget, this.#selectedTier)
    ) {
      throw failProcessHostProtocol("capability_invalid");
    }
    if (
      message.type === processHostMessageType.started &&
      !sameOptionalTerminalIdentity(
        message.body.terminal,
        this.#terminalIdentity,
      )
    ) {
      throw failProcessHostProtocol("receipt_invalid");
    }
  }

  #validateTerminalBinding(message: ProcessHostMessage): void {
    if (
      (message.type === processHostMessageType.terminalClose ||
        message.type === processHostMessageType.terminalResize ||
        message.type === processHostMessageType.terminalSignal ||
        message.type === processHostMessageType.terminalWrite) &&
      (!sameTerminalAuthority(message.body, this.#terminalIdentity) ||
        this.#selectedTier !== "local_user_interactive_terminal" ||
        this.#pendingTerminalRequest !== undefined ||
        this.#terminalIdentity === undefined ||
        this.#terminalIdentity.nativeOperationSequence >=
          maximumTerminalOperationSequence ||
        message.body.nativeOperationSequence !==
          this.#terminalIdentity.nativeOperationSequence + 1)
    ) {
      throw failProcessHostProtocol("receipt_invalid");
    }
    if (
      message.type === processHostMessageType.terminalAcknowledged &&
      !validTerminalAcknowledgementContext([
        message.body,
        this.#pendingTerminalRequest,
        this.#preparedTarget,
        this.#selectedTier,
      ])
    ) {
      throw failProcessHostProtocol("receipt_invalid");
    }
  }
}

const sameTerminalAuthority = (
  left: ProcessHostTerminalIdentity,
  right: ProcessHostTerminalIdentity | undefined,
): boolean =>
  left.terminalId === right?.terminalId &&
  left.generation === right?.generation;

const sameOptionalTerminalIdentity = (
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

const validTerminalAcknowledgementContext = (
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

const validCleanupProof = (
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

type CompiledProcessHostLifecycleKey = string & {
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

const compiledProcessHostLifecycle = compileProcessHostLifecycle();

const compiledLifecycleState = (
  key: CompiledProcessHostLifecycleKey,
): CompiledProcessHostLifecycleState => {
  const state = compiledProcessHostLifecycle.states.get(key);
  if (state === undefined) {
    throw new TypeError("The compiled process-host lifecycle is invalid.");
  }
  return state;
};

/** Where a launch that already started ends up: the lifecycle's `running`. */
const runningLifecycle = (): CompiledProcessHostLifecycleKey =>
  (["launch", "prepared", "start", "started"] as const).reduce((key, type) => {
    const next = compiledLifecycleState(key).transitions.get(type);
    if (next === undefined) throw failProcessHostProtocol("order_invalid");
    return next;
  }, compiledProcessHostLifecycle.initial);

const lifecycleEvent = (
  type: ProcessHostMessageType,
): ProcessHostLifecycleEvent => {
  const event = lifecycleEvents.get(type);
  if (event === undefined) throw failProcessHostProtocol("message_invalid");
  return event;
};
