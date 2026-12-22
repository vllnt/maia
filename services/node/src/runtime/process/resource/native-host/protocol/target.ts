import {
  type ProcessContainmentTier,
  processResourcePolicy,
  type ProcessStreamLimits,
} from "../../contract/index.js";

import {
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  PROCESS_HOST_REQUIRED_TARGET_LIMIT_BITMAP,
  processHostCapabilityBit,
  type ProcessHostLaunchPayload,
  type ProcessHostTargetTriple,
} from "./contract.js";
import {
  failProcessHostProtocol,
  type ProcessHostPayloadWriter,
  requireEncodedProcessHostValue,
} from "./frame.js";

const targetTripleEntries = [
  ["darwin-arm64", 1],
  ["linux-arm64", 2],
  ["linux-x64", 3],
  ["win32-x64", 4],
] as const satisfies readonly (readonly [ProcessHostTargetTriple, number])[];

const targetTripleId = new Map<ProcessHostTargetTriple, number>(
  targetTripleEntries,
);

const targetTripleFromId = new Map<number, ProcessHostTargetTriple>(
  targetTripleEntries.map(([triple, id]) => [id, triple]),
);

const tierEntries = [
  ["hard_containment", 1],
  ["vouched_runtime", 2],
  ["cooperative_multi_pgid", 3],
  ["local_user_interactive_terminal", 4],
  ["cooperative_pi_rpc_conversation", 5],
] as const satisfies readonly (readonly [ProcessContainmentTier, number])[];

const tierId = new Map<ProcessContainmentTier, number>(tierEntries);

const tierFromId = new Map<number, ProcessContainmentTier>(
  tierEntries.map(([tier, id]) => [id, tier]),
);

export const encodeProcessHostTargetTriple = (
  value: ProcessHostTargetTriple,
): number => requireEncodedProcessHostValue(targetTripleId, value);

export const encodeProcessHostTier = (value: ProcessContainmentTier): number =>
  requireEncodedProcessHostValue(tierId, value);

export const decodeProcessHostTargetTriple = (
  id: number,
): ProcessHostTargetTriple => {
  const value = targetTripleFromId.get(id);
  if (value === undefined) throw failProcessHostProtocol("message_invalid");
  return value;
};

export const decodeProcessHostTier = (id: number): ProcessContainmentTier => {
  const value = tierFromId.get(id);
  if (value === undefined) throw failProcessHostProtocol("message_invalid");
  return value;
};

export const isLinuxProcessHostTarget = (
  targetTriple: ProcessHostTargetTriple | undefined,
): boolean => targetTriple === "linux-arm64" || targetTriple === "linux-x64";

/**
 * macOS runs cooperative tiers. Hard platforms contain every tree, except a
 * person's Terminal on Linux, which runs with the person's own authority.
 */
export const validProcessHostTierForTarget = (
  targetTriple: ProcessHostTargetTriple,
  tier: ProcessContainmentTier,
): boolean =>
  targetTriple === "darwin-arm64"
    ? tier === "vouched_runtime" ||
      tier === "cooperative_multi_pgid" ||
      tier === "local_user_interactive_terminal" ||
      tier === "cooperative_pi_rpc_conversation"
    : tier === "hard_containment" ||
      (isLinuxProcessHostTarget(targetTriple) &&
        tier === "local_user_interactive_terminal");

export const validProcessHostCapabilityForTier = (
  capabilityBitmap: bigint,
  tier: ProcessContainmentTier,
): boolean =>
  (capabilityBitmap & ~PROCESS_HOST_KNOWN_CAPABILITY_BITMAP) === 0n &&
  (tier === "hard_containment"
    ? (capabilityBitmap & PROCESS_HOST_REQUIRED_TARGET_LIMIT_BITMAP) ===
        PROCESS_HOST_REQUIRED_TARGET_LIMIT_BITMAP &&
      (capabilityBitmap & processHostCapabilityBit.survivorCleanup) !== 0n
    : (capabilityBitmap & processHostCapabilityBit.targetWallTimeLimit) !==
        0n &&
      (capabilityBitmap &
        (processHostCapabilityBit.survivorCleanup |
          processHostCapabilityBit.targetCpuTimeLimit |
          processHostCapabilityBit.targetMemoryLimit |
          processHostCapabilityBit.targetProcessCountLimit)) ===
        0n);

export const writeLaunchPreamble = (
  writer: ProcessHostPayloadWriter,
  launch: ProcessHostLaunchPayload,
): void => {
  const {
    invocationAttachment,
    limits,
    selectedTier,
    standardInput,
    targetTriple,
  } = launch;
  writer.u16(encodeProcessHostTargetTriple(targetTriple));
  writer.u16(encodeProcessHostTier(selectedTier));
  writer.u64(limits.maximumCpuTimeMilliseconds);
  writer.u64(limits.maximumMemoryBytes);
  writer.u32(limits.maximumProcessCount);
  writer.u64(limits.maximumWallTimeMilliseconds);
  writer.u16(standardInput === "pipe" ? 1 : 0);
  writer.u16(invocationAttachment === "inherited-handle" ? 1 : 0);
};

export const writeStreamLimits = (
  writer: ProcessHostPayloadWriter,
  streamLimits: ProcessStreamLimits,
): void => {
  writer.u32(streamLimits.maximumDataChunkBytes);
  writer.u32(streamLimits.maximumPendingInputBytes);
  writer.u32(streamLimits.maximumPendingOutputBytes);
};

export const writeInteractiveTerminal = (
  writer: ProcessHostPayloadWriter,
  launch: ProcessHostLaunchPayload,
): void => {
  if (launch.selectedTier !== "local_user_interactive_terminal") return;
  const terminal = launch.interactiveTerminal;
  if (terminal === undefined) throw failProcessHostProtocol("message_invalid");
  writer.string16(
    terminal.terminalId,
    processResourcePolicy.maximumIdentifierBytes,
  );
  writer.u16(terminal.generation);
  writer.u32(terminal.nativeOperationSequence);
  writer.u16(terminal.columns);
  writer.u16(terminal.rows);
};

export const writeLaunchArguments = (
  writer: ProcessHostPayloadWriter,
  arguments_: readonly string[],
): void => {
  if (arguments_.length > processResourcePolicy.maximumArguments) {
    throw failProcessHostProtocol("message_invalid");
  }
  writer.u16(arguments_.length);
  arguments_.forEach((argument) => {
    writer.string32(
      argument,
      processResourcePolicy.maximumIndividualArgumentBytes,
      true,
    );
  });
};
