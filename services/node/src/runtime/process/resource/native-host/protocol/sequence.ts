import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  PROCESS_HOST_MAX_CONTROL_MESSAGES,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostFrame,
  type ProcessHostMessage,
  type ProcessHostMessageType,
  processHostMessageType,
  type ProcessHostSnapshotPayload,
  type ProcessHostTargetTriple,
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
  compiledLifecycleState,
  compiledProcessHostLifecycle,
  type CompiledProcessHostLifecycleKey,
  lifecycleEvent,
  runningLifecycle,
} from "./compiled-lifecycle.js";
import { maximumProcessHostDataChunkBytes } from "./launch.js";
import type { ProcessHostLifecycleState } from "./lifecycle.js";
import {
  decodeOwnedProcessHostFrameMessage,
  decodeProcessHostFrameMessage,
  makeProcessHostPreparedReceipt,
} from "./message.js";
import {
  type PendingTerminalRequest,
  sameOptionalTerminalIdentity,
  sameTerminalAuthority,
  validCleanupProof,
  validTerminalAcknowledgementContext,
} from "./proofs.js";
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
