import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  copyBoundedProcessHostBytes,
  decodeOwnedProcessHostFrame,
  decodeOwnedProcessHostFrameMessage,
  decodeOwnedProcessHostFrameOfType,
  decodeProcessHostFrame,
  decodeProcessHostFrameMessage,
  decodeStoredProcessHostSnapshotPayload,
  failProcessHostProtocol,
  isLinuxProcessHostTarget,
  makeProcessHostPreparedReceipt,
  maximumProcessHostDataChunkBytes,
  PROCESS_HOST_MAX_CONTROL_MESSAGES,
  PROCESS_HOST_NONCE_BYTES,
  processHostBytesEqual,
  type ProcessHostCleanupProof,
  type ProcessHostFrame,
  type ProcessHostMessage,
  type ProcessHostMessageType,
  processHostMessageType,
  type ProcessHostSnapshotPayload,
  type ProcessHostTargetTriple,
  type ProcessHostTerminalIdentity,
  validateEncodedProcessHostSnapshotPayload,
} from "../protocol/index.js";

import {
  compileProcessHostLifecycle,
  type ProcessHostLifecycleEvent,
  type ProcessHostLifecycleState,
} from "./lifecycle.js";
import { ProcessHostTerminalBinding } from "./terminal.js";

const streamMessageTypes = new Set<ProcessHostMessageType>([
  processHostMessageType.snapshot,
  processHostMessageType.stderrData,
  processHostMessageType.stdinData,
  processHostMessageType.stdoutData,
  processHostMessageType.terminalWrite,
]);

/**
 * The lifecycle event each message type takes. The ATTACH family has none: it
 * belongs on the control socket, never on the launch connection.
 */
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

const initialLifecycle = compileProcessHostLifecycle([
  ...lifecycleEvents.values(),
]);

const lifecycleEvent = (
  type: ProcessHostMessageType,
): ProcessHostLifecycleEvent => {
  const event = lifecycleEvents.get(type);
  if (event === undefined) throw failProcessHostProtocol("message_invalid");
  return event;
};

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

type ProcessHostPreparedBody = Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.prepared }
>["body"];

/** Stateful order, direction, nonce, receipt and capability validator. */
export class ProcessHostProtocolSequence {
  #capabilityBitmap?: bigint;
  #controlMessages = 0;
  #lifecycle = initialLifecycle;
  readonly #nonce: Buffer;
  #preparedReceipt?: Buffer;
  #preparedTarget?: ProcessHostTargetTriple;
  #selectedTier?: ProcessContainmentTier;
  readonly #terminal = new ProcessHostTerminalBinding();

  constructor(nonce: Uint8Array) {
    this.#nonce = copyBoundedProcessHostBytes(
      nonce,
      PROCESS_HOST_NONCE_BYTES,
      PROCESS_HOST_NONCE_BYTES,
    );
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
    (["launch", "prepared", "start", "started"] as const).forEach((type) => {
      sequence.#advance(type);
    });
    sequence.#capabilityBitmap = input.capabilityBitmap;
    sequence.#preparedTarget = input.targetTriple;
    sequence.#selectedTier = input.selectedTier;
    sequence.#terminal.bind(input.terminal);
    return sequence;
  }

  get state(): ProcessHostLifecycleState {
    return this.#lifecycle.description;
  }

  can(type: ProcessHostMessageType): boolean {
    return this.#lifecycle.transitions.has(lifecycleEvent(type).type);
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
    const capabilityBitmap = validateEncodedProcessHostSnapshotPayload(
      frame.payload,
    );
    this.#requireNonce(frame);
    this.#requireCapability(capabilityBitmap);
    this.#advance("snapshot");
    return frame.payload;
  }

  #acceptFrame(
    frame: ProcessHostFrame,
    decodeMessage: (frame: ProcessHostFrame) => ProcessHostMessage,
  ): ProcessHostMessage {
    const message = decodeMessage(frame);
    this.#requireNonce(frame);
    if (!streamMessageTypes.has(message.type)) {
      this.#controlMessages += 1;
      if (this.#controlMessages > PROCESS_HOST_MAX_CONTROL_MESSAGES) {
        throw failProcessHostProtocol("frame_limit");
      }
    }
    this.#validateBinding(message);
    this.#advance(lifecycleEvent(message.type).type);
    this.#recordBinding(frame, message);
    return message;
  }

  /** Moves the lifecycle on by one event, or refuses an event its state does not allow. */
  #advance(eventType: ProcessHostLifecycleEvent["type"]): void {
    const next = this.#lifecycle.transitions.get(eventType);
    if (next === undefined) throw failProcessHostProtocol("order_invalid");
    this.#lifecycle = next;
  }

  #requireCapability(capabilityBitmap: bigint): void {
    if (capabilityBitmap !== this.#capabilityBitmap) {
      throw failProcessHostProtocol("capability_invalid");
    }
  }

  #requireNonce(frame: Pick<ProcessHostFrame, "nonce">): void {
    if (!processHostBytesEqual(frame.nonce, this.#nonce)) {
      throw failProcessHostProtocol("nonce_invalid");
    }
  }

  #recordBinding(frame: ProcessHostFrame, message: ProcessHostMessage): void {
    if (message.type === processHostMessageType.launch) {
      this.#preparedReceipt = makeProcessHostPreparedReceipt(
        frame.nonce,
        frame.payload,
      );
      this.#preparedTarget = message.body.targetTriple;
      this.#selectedTier = message.body.selectedTier;
      this.#terminal.bind(message.body.interactiveTerminal);
    }
    if (message.type === processHostMessageType.prepared) {
      this.#capabilityBitmap = message.body.capabilityBitmap;
    }
    this.#terminal.record(message);
  }

  /** Refuses a message that does not match what the launch and the helper bound. */
  #validateBinding(message: ProcessHostMessage): void {
    if (message.type === processHostMessageType.cleanup) {
      this.#requireCleanupProof(message.body);
    }
    if (message.type === processHostMessageType.prepared) {
      this.#requirePreparedReceipt(message.body);
    }
    if (message.type === processHostMessageType.snapshot) {
      this.#requireCapability(message.body.capabilityBitmap);
    }
    if (
      message.type === processHostMessageType.stderrData ||
      message.type === processHostMessageType.stdoutData
    ) {
      this.#requireChunkWithinLimit(message.body.byteLength);
    }
    this.#terminal.validate(message, this.#preparedTarget, this.#selectedTier);
  }

  #requireChunkWithinLimit(byteLength: number): void {
    if (byteLength > maximumProcessHostDataChunkBytes(this.#selectedTier)) {
      throw failProcessHostProtocol("message_invalid");
    }
  }

  #requireCleanupProof(proof: ProcessHostCleanupProof): void {
    if (!validCleanupProof(proof, this.#preparedTarget, this.#selectedTier)) {
      throw failProcessHostProtocol("capability_invalid");
    }
  }

  #requirePreparedReceipt(prepared: ProcessHostPreparedBody): void {
    if (
      this.#preparedReceipt === undefined ||
      !processHostBytesEqual(prepared.receipt, this.#preparedReceipt) ||
      prepared.targetTriple !== this.#preparedTarget ||
      prepared.selectedTier !== this.#selectedTier
    ) {
      throw failProcessHostProtocol("receipt_invalid");
    }
  }
}
