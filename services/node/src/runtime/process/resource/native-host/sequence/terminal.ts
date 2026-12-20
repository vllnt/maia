import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  failProcessHostProtocol,
  isLinuxProcessHostTarget,
  type ProcessHostMessage,
  type ProcessHostMessageType,
  processHostMessageType,
  type ProcessHostTargetTriple,
  type ProcessHostTerminalAcknowledgement,
  type ProcessHostTerminalIdentity,
} from "../protocol/index.js";

const maximumTerminalOperationSequence = 2_147_483_647;

/** A request the helper answers with one acknowledgement. */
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

const terminalRequestTypes: ReadonlySet<ProcessHostMessageType> = new Set([
  processHostMessageType.terminalClose,
  processHostMessageType.terminalResize,
  processHostMessageType.terminalSignal,
  processHostMessageType.terminalWrite,
]);

const isTerminalRequest = (
  message: ProcessHostMessage,
): message is PendingTerminalRequest => terminalRequestTypes.has(message.type);

const sameTerminalAuthority = (
  left: ProcessHostTerminalIdentity,
  right: ProcessHostTerminalIdentity,
): boolean =>
  left.terminalId === right.terminalId && left.generation === right.generation;

const sameOptionalTerminalIdentity = (
  left: ProcessHostTerminalIdentity | undefined,
  right: ProcessHostTerminalIdentity | undefined,
): boolean =>
  left === undefined || right === undefined
    ? left === right
    : sameTerminalAuthority(left, right) &&
      left.nativeOperationSequence === right.nativeOperationSequence;

type TerminalWriteRequest = Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.terminalWrite }
>;

/** Whether the Terminal's target and tier let a cooperative close prove its cleanup. */
const closeCanBeProven = (
  target: ProcessHostTargetTriple | undefined,
  tier: ProcessContainmentTier | undefined,
): boolean =>
  (target === "darwin-arm64" || isLinuxProcessHostTarget(target)) &&
  tier === "local_user_interactive_terminal";

const answersWrite = (
  acknowledgement: ProcessHostTerminalAcknowledgement,
  request: TerminalWriteRequest,
): boolean =>
  acknowledgement.operation === "write" &&
  acknowledgement.inputId === request.body.inputId &&
  acknowledgement.inputSequence === request.body.inputSequence &&
  acknowledgement.byteLength === request.body.byteLength &&
  acknowledgement.acceptedBytes === request.body.byteLength &&
  acknowledgement.sha256 === request.body.sha256;

/** Whether the acknowledgement repeats what the request asked, and proves a close. */
const answers = (
  acknowledgement: ProcessHostTerminalAcknowledgement,
  request: PendingTerminalRequest,
  closeProvable: boolean,
): boolean => {
  switch (request.type) {
    case processHostMessageType.terminalClose:
      return (
        acknowledgement.operation === "close" &&
        closeProvable &&
        acknowledgement.cleanup === "cooperative_known_descendants_absent"
      );
    case processHostMessageType.terminalResize:
      return (
        acknowledgement.operation === "resize" &&
        acknowledgement.columns === request.body.columns &&
        acknowledgement.rows === request.body.rows
      );
    case processHostMessageType.terminalSignal:
      return (
        acknowledgement.operation === "signal" &&
        acknowledgement.signal === request.body.signal
      );
    case processHostMessageType.terminalWrite:
      return answersWrite(acknowledgement, request);
  }
};

/**
 * The Terminal a connection drives: the identity of its last operation and the
 * one request that still awaits its acknowledgement. Each frame about the
 * Terminal must match both, and a refused frame leaves both as they were.
 */
export class ProcessHostTerminalBinding {
  #identity?: ProcessHostTerminalIdentity;
  #pending?: PendingTerminalRequest;

  /** Binds the identity of the launch, or of the earlier launch of an adopted helper. */
  bind(identity: ProcessHostTerminalIdentity | undefined): void {
    this.#identity = identity;
  }

  /** Takes a request or an acknowledgement into the binding; other frames leave it alone. */
  record(message: ProcessHostMessage): void {
    if (isTerminalRequest(message)) {
      this.#pending = message;
      this.#identity = message.body;
    } else if (message.type === processHostMessageType.terminalAcknowledged) {
      this.#pending = undefined;
    }
  }

  /** Refuses a started, request or acknowledgement frame that does not match the Terminal. */
  validate(
    message: ProcessHostMessage,
    target: ProcessHostTargetTriple | undefined,
    tier: ProcessContainmentTier | undefined,
  ): void {
    if (!this.#matches(message, target, tier)) {
      throw failProcessHostProtocol("receipt_invalid");
    }
  }

  #matches(
    message: ProcessHostMessage,
    target: ProcessHostTargetTriple | undefined,
    tier: ProcessContainmentTier | undefined,
  ): boolean {
    if (message.type === processHostMessageType.started) {
      return sameOptionalTerminalIdentity(
        message.body.terminal,
        this.#identity,
      );
    }
    if (message.type === processHostMessageType.terminalAcknowledged) {
      return this.#answersPending(message.body, closeCanBeProven(target, tier));
    }
    return (
      !isTerminalRequest(message) ||
      this.#followsLastOperation(message.body, tier)
    );
  }

  #answersPending(
    acknowledgement: ProcessHostTerminalAcknowledgement,
    closeProvable: boolean,
  ): boolean {
    const request = this.#pending;
    return (
      request !== undefined &&
      sameTerminalAuthority(acknowledgement, request.body) &&
      acknowledgement.nativeOperationSequence ===
        request.body.nativeOperationSequence &&
      answers(acknowledgement, request, closeProvable)
    );
  }

  /** A person's Terminal takes one request at a time, each the next operation after the last. */
  #followsLastOperation(
    request: ProcessHostTerminalIdentity,
    tier: ProcessContainmentTier | undefined,
  ): boolean {
    const identity = this.#identity;
    return (
      identity !== undefined &&
      tier === "local_user_interactive_terminal" &&
      this.#pending === undefined &&
      sameTerminalAuthority(request, identity) &&
      identity.nativeOperationSequence < maximumTerminalOperationSequence &&
      request.nativeOperationSequence === identity.nativeOperationSequence + 1
    );
  }
}
