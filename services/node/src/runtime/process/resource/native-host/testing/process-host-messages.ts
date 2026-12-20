import { createHash } from "node:crypto";

import {
  decodeProcessHostFrame,
  encodeProcessHostMessage,
  makeProcessHostPreparedReceipt,
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  PROCESS_HOST_NONCE_BYTES,
  processHostCapabilityBit,
  type ProcessHostLaunchPayload,
  type ProcessHostMessage,
  processHostMessageType,
  type ProcessHostTerminalAcknowledgement,
  type ProcessHostTerminalIdentity,
} from "../protocol/index.js";

export type TerminalOperation = {
  readonly acknowledge: (
    identity: ProcessHostTerminalIdentity,
  ) => ProcessHostMessage;
  readonly request: (
    identity: ProcessHostTerminalIdentity,
  ) => ProcessHostMessage;
};

type PreparedBody = Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.prepared }
>["body"];

export const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 90);
export const otherNonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 33);

/** Every capability the sequence tests bind, but the four a host may lack. */
export const capabilityBitmap =
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP &
  ~(
    processHostCapabilityBit.survivorCleanup |
    processHostCapabilityBit.targetCpuTimeLimit |
    processHostCapabilityBit.targetMemoryLimit |
    processHostCapabilityBit.targetProcessCountLimit
  );

export const frameOf = (
  message: ProcessHostMessage,
  from: Uint8Array = nonce,
): Buffer => encodeProcessHostMessage(from, message);

export const launchPayload = (
  override: Partial<ProcessHostLaunchPayload> = {},
): ProcessHostLaunchPayload => ({
  arguments_: ["status"],
  environment: { ["LANG"]: "C.UTF-8" },
  executable: "/usr/bin/git",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  selectedTier: "vouched_runtime",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  targetTriple: "darwin-arm64",
  workingDirectory: "/private/tmp/repository",
  ...override,
});

export const terminalIdentity = (
  nativeOperationSequence: number,
  override: Partial<ProcessHostTerminalIdentity> = {},
): ProcessHostTerminalIdentity => ({
  generation: 1,
  nativeOperationSequence,
  terminalId: "terminal_sequence",
  ...override,
});

export const terminalPayload = (): ProcessHostLaunchPayload =>
  launchPayload({
    arguments_: ["-l"],
    executable: "/bin/zsh",
    interactiveTerminal: { columns: 80, ...terminalIdentity(1), rows: 24 },
    selectedTier: "local_user_interactive_terminal",
    streamLimits: {
      maximumDataChunkBytes: 32 * 1024,
      maximumPendingInputBytes: 64 * 1024,
      maximumPendingOutputBytes: 256 * 1024,
    },
  });

export const launchMessage = (
  body: ProcessHostLaunchPayload,
): ProcessHostMessage => ({ body, type: processHostMessageType.launch });

/** The receipt a helper answers a LAUNCH with, bound to the nonce that sent it. */
export const preparedReceipt = (
  launched: ProcessHostLaunchPayload,
  receiptNonce: Uint8Array = nonce,
): Buffer =>
  makeProcessHostPreparedReceipt(
    receiptNonce,
    decodeProcessHostFrame(frameOf(launchMessage(launched))).payload,
  );

export const preparedMessage = (
  launched: ProcessHostLaunchPayload,
  override: Partial<PreparedBody> = {},
): ProcessHostMessage => ({
  body: {
    capabilityBitmap,
    receipt: preparedReceipt(launched),
    selectedTier: launched.selectedTier,
    targetTriple: launched.targetTriple,
    ...override,
  },
  type: processHostMessageType.prepared,
});

export const startMessage: ProcessHostMessage = {
  type: processHostMessageType.start,
};

export const startedMessage = (
  terminal?: ProcessHostTerminalIdentity,
): ProcessHostMessage => ({
  body:
    terminal === undefined
      ? { monotonicTimeNanoseconds: 1n }
      : { monotonicTimeNanoseconds: 1n, terminal },
  type: processHostMessageType.started,
});

export const exitMessage: ProcessHostMessage = {
  body: { code: 0, signal: "none" },
  type: processHostMessageType.exit,
};

export const cleanupMessage = (
  proof: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.cleanup }
  >["body"],
): ProcessHostMessage => ({
  body: proof,
  type: processHostMessageType.cleanup,
});

export const outputMessage = (bytes: number): ProcessHostMessage => ({
  body: Buffer.alloc(bytes, 0x20),
  type: processHostMessageType.stdoutData,
});

const metrics = () => ({
  cpuTimeMilliseconds: { state: "available", value: 12n } as const,
  fileDescriptorCount: { state: "available", value: 4n } as const,
  ioReadBytes: { state: "available", value: 20n } as const,
  ioWriteBytes: { state: "available", value: 30n } as const,
  memoryBytes: { reason: "not_exposed", state: "unavailable" } as const,
  observedPeakRssBytes: { state: "available", value: 120n } as const,
  processCount: { reason: "process_churn", state: "unavailable" } as const,
  rssBytes: { state: "available", value: 100n } as const,
  wallTimeMilliseconds: { state: "available", value: 50n } as const,
});

const unavailable = { reason: "not_exposed", state: "unavailable" } as const;

const unavailableMetrics = () => ({
  cpuTimeMilliseconds: unavailable,
  fileDescriptorCount: unavailable,
  ioReadBytes: unavailable,
  ioWriteBytes: unavailable,
  memoryBytes: unavailable,
  observedPeakRssBytes: unavailable,
  processCount: unavailable,
  rssBytes: unavailable,
  wallTimeMilliseconds: unavailable,
});

export const snapshotMessage: ProcessHostMessage = {
  body: { capabilityBitmap, host: metrics(), target: metrics() },
  type: processHostMessageType.snapshot,
};

/** A snapshot whose capability differs from the one PREPARED bound. */
export const driftedSnapshotMessage: ProcessHostMessage = {
  body: {
    capabilityBitmap: 15n,
    host: unavailableMetrics(),
    target: unavailableMetrics(),
  },
  type: processHostMessageType.snapshot,
};

export const writeDigest = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

const acknowledged = (
  body: ProcessHostTerminalAcknowledgement,
): ProcessHostMessage => ({
  body,
  type: processHostMessageType.terminalAcknowledged,
});

export const closeAcknowledgement = (
  identity: ProcessHostTerminalIdentity,
): ProcessHostMessage =>
  acknowledged({
    ...identity,
    cleanup: "cooperative_known_descendants_absent",
    operation: "close",
  });

export const resizeAcknowledgement = (
  identity: ProcessHostTerminalIdentity,
  columns = 80,
  rows = 24,
): ProcessHostMessage =>
  acknowledged({ ...identity, columns, operation: "resize", rows });

export const signalAcknowledgement = (
  identity: ProcessHostTerminalIdentity,
  signal: "hangup" | "interrupt" | "terminate" = "interrupt",
): ProcessHostMessage =>
  acknowledged({ ...identity, operation: "signal", signal });

export const writeAcknowledgement = (
  identity: ProcessHostTerminalIdentity,
  override: Partial<{
    readonly byteLength: number;
    readonly inputId: string;
    readonly inputSequence: number;
    readonly sha256: string;
  }> = {},
): ProcessHostMessage =>
  acknowledged({
    ...identity,
    acceptedBytes: override.byteLength ?? 1,
    byteLength: 1,
    inputId: "input_sequence",
    inputSequence: 1,
    operation: "write",
    sha256: writeDigest("a"),
    ...override,
  });

export const closeOperation: TerminalOperation = {
  acknowledge: closeAcknowledgement,
  request: (identity) => ({
    body: identity,
    type: processHostMessageType.terminalClose,
  }),
};

export const resizeOperation: TerminalOperation = {
  acknowledge: resizeAcknowledgement,
  request: (identity) => ({
    body: { ...identity, columns: 80, rows: 24 },
    type: processHostMessageType.terminalResize,
  }),
};

export const signalOperation: TerminalOperation = {
  acknowledge: signalAcknowledgement,
  request: (identity) => ({
    body: { ...identity, signal: "interrupt" },
    type: processHostMessageType.terminalSignal,
  }),
};

export const writeOperation: TerminalOperation = {
  acknowledge: writeAcknowledgement,
  request: (identity) => ({
    body: {
      ...identity,
      byteLength: 1,
      bytes: Buffer.of(0x61),
      inputId: "input_sequence",
      inputSequence: 1,
      sha256: writeDigest("a"),
    },
    type: processHostMessageType.terminalWrite,
  }),
};
