import { posix, win32 } from "node:path";

import {
  type ProcessContainmentTier,
  type ProcessResourceLimits,
  processResourcePolicy,
  type ProcessStreamLimits,
} from "../../contract/index.js";
import type {
  ProcessHostLaunchPayload,
  ProcessHostTargetTriple,
} from "../wire/index.js";
import {
  failProcessHostProtocol,
  ProcessHostPayloadReader,
  ProcessHostPayloadWriter,
  processHostSafeNumber,
} from "../wire/index.js";
import {
  decodeProcessHostTargetTriple,
  decodeProcessHostTier,
  validProcessHostTierForTarget,
  writeInteractiveTerminal,
  writeLaunchArguments,
  writeLaunchPreamble,
  writeStreamLimits,
} from "../wire/index.js";
export {
  decodeProcessHostTargetTriple,
  decodeProcessHostTier,
  encodeProcessHostTargetTriple,
  encodeProcessHostTier,
  isLinuxProcessHostTarget,
  validProcessHostCapabilityForTier,
  validProcessHostTierForTarget,
} from "../wire/index.js";

const compareText = (left: string, right: string): number => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

const sortedEnvironmentEntries = (
  launch: ProcessHostLaunchPayload,
): readonly (readonly [string, string])[] => {
  const environment = Object.entries(launch.environment).sort(
    ([left], [right]) => compareText(left, right),
  );
  const windowsKeys = environment.map(([key]) => key.toUpperCase());
  if (
    environment.length > processResourcePolicy.maximumEnvironmentEntries ||
    (launch.targetTriple === "win32-x64" &&
      new Set(windowsKeys).size !== environment.length)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return environment;
};

const writeLaunchEnvironment = (
  writer: ProcessHostPayloadWriter,
  launch: ProcessHostLaunchPayload,
): void => {
  const environment = sortedEnvironmentEntries(launch);
  writer.u16(environment.length);
  environment.forEach(([key, value]) => {
    writer.string16(key, processResourcePolicy.maximumEnvironmentKeyBytes);
    writer.string32(value, processResourcePolicy.maximumEnvironmentBytes, true);
  });
};

export const encodeProcessHostLaunchPayload = (
  launch: ProcessHostLaunchPayload,
): Buffer => {
  validateDecodedLaunch(launch);
  const writer = new ProcessHostPayloadWriter();
  writeLaunchPreamble(writer, launch);
  writer.string32(launch.executable, processResourcePolicy.maximumPathBytes);
  writer.string32(
    launch.workingDirectory,
    processResourcePolicy.maximumPathBytes,
  );
  writeLaunchArguments(writer, launch.arguments_);
  writeLaunchEnvironment(writer, launch);
  writeStreamLimits(writer, launch.streamLimits);
  writeInteractiveTerminal(writer, launch);
  return writer.finish();
};

type DecodedLaunchPreamble = Pick<
  ProcessHostLaunchPayload,
  | "invocationAttachment"
  | "limits"
  | "selectedTier"
  | "standardInput"
  | "targetTriple"
>;

const readResourceLimits = (
  reader: ProcessHostPayloadReader,
): ProcessResourceLimits => {
  const limits = {
    maximumCpuTimeMilliseconds: processHostSafeNumber(reader.u64()),
    maximumMemoryBytes: processHostSafeNumber(reader.u64()),
    maximumProcessCount: reader.u32(),
  };
  return Object.freeze({
    ...limits,
    maximumWallTimeMilliseconds: processHostSafeNumber(reader.u64()),
  });
};

const readStreamLimits = (
  reader: ProcessHostPayloadReader,
): ProcessStreamLimits =>
  Object.freeze({
    maximumDataChunkBytes: reader.u32(),
    maximumPendingInputBytes: reader.u32(),
    maximumPendingOutputBytes: reader.u32(),
  });

const readLaunchPreamble = (
  reader: ProcessHostPayloadReader,
): DecodedLaunchPreamble => {
  const targetTriple = decodeProcessHostTargetTriple(reader.u16());
  const selectedTier = decodeProcessHostTier(reader.u16());
  const limits = readResourceLimits(reader);
  const standardInputId = reader.u16();
  const invocationAttachmentId = reader.u16();
  if (
    (standardInputId !== 0 && standardInputId !== 1) ||
    (invocationAttachmentId !== 0 && invocationAttachmentId !== 1)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return {
    ...(invocationAttachmentId === 1
      ? { invocationAttachment: "inherited-handle" as const }
      : {}),
    limits,
    selectedTier,
    standardInput: standardInputId === 1 ? "pipe" : "ignore",
    targetTriple,
  };
};

const readLaunchArguments = (
  reader: ProcessHostPayloadReader,
): readonly string[] => {
  const count = reader.u16();
  if (count > processResourcePolicy.maximumArguments) {
    throw failProcessHostProtocol("message_invalid");
  }
  return Object.freeze(
    Array.from({ length: count }, () =>
      reader.string32(
        processResourcePolicy.maximumIndividualArgumentBytes,
        true,
      ),
    ),
  );
};

const readLaunchEnvironment = (
  reader: ProcessHostPayloadReader,
  targetTriple: ProcessHostTargetTriple,
): Readonly<Record<string, string>> => {
  const count = reader.u16();
  if (count > processResourcePolicy.maximumEnvironmentEntries) {
    throw failProcessHostProtocol("message_invalid");
  }
  const entries = Array.from(
    { length: count },
    () =>
      [
        reader.string16(processResourcePolicy.maximumEnvironmentKeyBytes),
        reader.string32(processResourcePolicy.maximumEnvironmentBytes, true),
      ] as const,
  );
  const keys = entries.map(([key]) => key);
  const comparisonKeys =
    targetTriple === "win32-x64" ? keys.map((key) => key.toUpperCase()) : keys;
  if (new Set(comparisonKeys).size !== keys.length) {
    throw failProcessHostProtocol("message_invalid");
  }
  return Object.freeze(Object.fromEntries(entries));
};

const readInteractiveTerminal = (
  reader: ProcessHostPayloadReader,
  selectedTier: ProcessContainmentTier,
): ProcessHostLaunchPayload["interactiveTerminal"] => {
  if (selectedTier !== "local_user_interactive_terminal") return;
  const terminalId = reader.string16(
    processResourcePolicy.maximumIdentifierBytes,
  );
  const generation = reader.u16();
  const nativeOperationSequence = reader.u32();
  const columns = reader.u16();
  const rows = reader.u16();
  return Object.freeze({
    columns,
    generation,
    nativeOperationSequence,
    rows,
    terminalId,
  });
};

export const decodeProcessHostLaunchPayload = (
  payload: Uint8Array,
): ProcessHostLaunchPayload => {
  const reader = new ProcessHostPayloadReader(payload);
  const preamble = readLaunchPreamble(reader);
  const executable = reader.string32(processResourcePolicy.maximumPathBytes);
  const workingDirectory = reader.string32(
    processResourcePolicy.maximumPathBytes,
  );
  const arguments_ = readLaunchArguments(reader);
  const environment = readLaunchEnvironment(reader, preamble.targetTriple);
  const streamLimits = readStreamLimits(reader);
  const interactiveTerminal = readInteractiveTerminal(
    reader,
    preamble.selectedTier,
  );
  reader.finish();
  const launch: ProcessHostLaunchPayload = {
    arguments_,
    environment,
    executable,
    ...(interactiveTerminal === undefined ? {} : { interactiveTerminal }),
    ...preamble,
    streamLimits,
    workingDirectory,
  };
  validateDecodedLaunch(launch);
  return Object.freeze(launch);
};

const validLaunchPathsAndCollections = (
  launch: ProcessHostLaunchPayload,
): boolean => {
  const {
    arguments_,
    environment,
    executable,
    targetTriple,
    workingDirectory,
  } = launch;
  const argumentBytes = arguments_.reduce(
    (total, argument) => total + Buffer.byteLength(argument, "utf8"),
    0,
  );
  const environmentBytes = Object.entries(environment).reduce(
    (total, [key, value]) =>
      total + Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8"),
    0,
  );
  return (
    validLaunchPath(executable, targetTriple) &&
    validLaunchPath(workingDirectory, targetTriple) &&
    argumentBytes <= processResourcePolicy.maximumArgumentBytes &&
    environmentBytes <= processResourcePolicy.maximumEnvironmentBytes &&
    Object.keys(environment).every((key) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/u.test(key),
    )
  );
};

const validLaunchPath = (
  value: string,
  targetTriple: ProcessHostTargetTriple,
): boolean => {
  if (targetTriple !== "win32-x64") return posix.isAbsolute(value);
  const driveAbsolute = /^[A-Za-z]:[\\/]/u.test(value);
  const uncAbsolute =
    /^(?:\\\\|\/\/)(?![?.](?:[\\/]|$))[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/u.test(
      value,
    );
  return win32.isAbsolute(value) && (driveAbsolute || uncAbsolute);
};

const validResourceLimits = (limits: ProcessResourceLimits): boolean =>
  Number.isSafeInteger(limits.maximumCpuTimeMilliseconds) &&
  limits.maximumCpuTimeMilliseconds > 0 &&
  limits.maximumCpuTimeMilliseconds <=
    processResourcePolicy.maximumCpuTimeMilliseconds &&
  Number.isSafeInteger(limits.maximumMemoryBytes) &&
  limits.maximumMemoryBytes > 0 &&
  limits.maximumMemoryBytes <= processResourcePolicy.maximumMemoryBytes &&
  Number.isSafeInteger(limits.maximumProcessCount) &&
  limits.maximumProcessCount > 0 &&
  limits.maximumProcessCount <= processResourcePolicy.maximumProcessCount &&
  Number.isSafeInteger(limits.maximumWallTimeMilliseconds) &&
  limits.maximumWallTimeMilliseconds > 0 &&
  limits.maximumWallTimeMilliseconds <=
    processResourcePolicy.maximumWallTimeMilliseconds;

/** Gives the largest data chunk a launch of this tier may ask a helper for. */
export const maximumProcessHostDataChunkBytes = (
  tier: ProcessContainmentTier | undefined,
): number =>
  tier === "local_user_interactive_terminal"
    ? processResourcePolicy.maximumInteractiveDataChunkBytes
    : processResourcePolicy.maximumDataChunkBytes;

const validStreamLimits = (
  streamLimits: ProcessStreamLimits,
  tier: ProcessContainmentTier,
): boolean =>
  Number.isSafeInteger(streamLimits.maximumDataChunkBytes) &&
  streamLimits.maximumDataChunkBytes > 0 &&
  streamLimits.maximumDataChunkBytes <=
    maximumProcessHostDataChunkBytes(tier) &&
  Number.isSafeInteger(streamLimits.maximumPendingInputBytes) &&
  streamLimits.maximumPendingInputBytes > 0 &&
  streamLimits.maximumPendingInputBytes <=
    processResourcePolicy.maximumPendingInputBytes &&
  Number.isSafeInteger(streamLimits.maximumPendingOutputBytes) &&
  streamLimits.maximumPendingOutputBytes > 0 &&
  streamLimits.maximumPendingOutputBytes <=
    processResourcePolicy.maximumPendingOutputBytes;

const validInteractiveTerminal = (
  launch: ProcessHostLaunchPayload,
): boolean => {
  const terminal = launch.interactiveTerminal;
  if (launch.selectedTier !== "local_user_interactive_terminal") {
    return terminal === undefined;
  }
  return (
    terminal !== undefined &&
    Number.isSafeInteger(terminal.columns) &&
    terminal.columns >= 2 &&
    terminal.columns <= 500 &&
    Number.isSafeInteger(terminal.generation) &&
    terminal.generation >= 1 &&
    terminal.generation <= 65_535 &&
    Number.isSafeInteger(terminal.nativeOperationSequence) &&
    terminal.nativeOperationSequence >= 1 &&
    terminal.nativeOperationSequence <= 2_147_483_647 &&
    Number.isSafeInteger(terminal.rows) &&
    terminal.rows >= 2 &&
    terminal.rows <= 300 &&
    terminal.terminalId.length > 0 &&
    Buffer.byteLength(terminal.terminalId, "utf8") <=
      processResourcePolicy.maximumIdentifierBytes &&
    !terminal.terminalId.includes("\0") &&
    launch.standardInput === "pipe"
  );
};

const validateDecodedLaunch = (launch: ProcessHostLaunchPayload): void => {
  const valid =
    validProcessHostTierForTarget(launch.targetTriple, launch.selectedTier) &&
    validLaunchPathsAndCollections(launch) &&
    validResourceLimits(launch.limits) &&
    validStreamLimits(launch.streamLimits, launch.selectedTier) &&
    validInteractiveTerminal(launch) &&
    (launch.invocationAttachment === undefined ||
      (launch.invocationAttachment === "inherited-handle" &&
        launch.targetTriple === "darwin-arm64" &&
        launch.selectedTier !== "local_user_interactive_terminal"));
  if (!valid) throw failProcessHostProtocol("message_invalid");
};
