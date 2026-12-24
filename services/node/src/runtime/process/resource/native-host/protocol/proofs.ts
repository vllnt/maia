import type { ProcessContainmentTier } from "../../contract/index.js";
import {
  type ProcessHostCleanupProof,
  type ProcessHostMessage,
  processHostMessageType,
  type ProcessHostTargetTriple,
  type ProcessHostTerminalAcknowledgement,
  type ProcessHostTerminalIdentity,
} from "../wire/index.js";

import { isLinuxProcessHostTarget } from "./launch.js";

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
