import { createHash } from "node:crypto";

import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_ROWS,
} from "@maiaos/protocol";

import {
  processResourcePolicy,
  type ProcessTerminationReason,
} from "../../contract/index.js";
import {
  PROCESS_HOST_LEASE_TOKEN_BYTES,
  PROCESS_HOST_MAX_DIAGNOSTIC_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_MAXIMUM_U16,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostCleanupProof,
  type ProcessHostFailureCode,
  type ProcessHostFailurePhase,
  type ProcessHostFrame,
  type ProcessHostLease,
  type ProcessHostMessage,
  type ProcessHostMessageType,
  processHostMessageType,
  type ProcessHostSignal,
  type ProcessHostSnapshotPayload,
  type ProcessHostTerminalAcknowledgement,
  type ProcessHostTerminalIdentity,
  type ProcessHostTerminalSignal,
} from "../wire/index.js";
import {
  copyBoundedProcessHostBytes,
  decodeProcessHostFrame,
  encodeProcessHostFrame,
  failProcessHostProtocol,
  makeProcessHostEnumCodec,
  ProcessHostPayloadReader,
  ProcessHostPayloadWriter,
} from "../wire/index.js";

import {
  decodeProcessHostLaunchPayload,
  decodeProcessHostTargetTriple,
  decodeProcessHostTier,
  encodeProcessHostLaunchPayload,
  encodeProcessHostTargetTriple,
  encodeProcessHostTier,
  validProcessHostCapabilityForTier,
  validProcessHostTierForTarget,
} from "./launch.js";
import {
  decodeProcessHostSnapshotPayload,
  encodeProcessHostSnapshotPayload,
} from "./snapshot.js";

const nullExitCode: null = JSON.parse("null");

const terminationReasonCodec =
  makeProcessHostEnumCodec<ProcessTerminationReason>([
    ["cpu_time_limit", 1],
    ["host_failure", 2],
    ["leader_exited", 3],
    ["manager_scope_closed", 4],
    ["manual", 5],
    ["memory_limit", 6],
    ["process_count_limit", 7],
    ["sampling_unavailable", 8],
    ["wall_time_limit", 9],
  ]);

const failurePhaseCodec = makeProcessHostEnumCodec<ProcessHostFailurePhase>([
  ["cleanup", 1],
  ["launch", 2],
  ["prepare", 3],
  ["protocol", 4],
  ["run", 5],
]);

const failureCodeCodec = makeProcessHostEnumCodec<ProcessHostFailureCode>([
  ["internal", 1],
  ["limit_unavailable", 2],
  ["outcome_unknown", 7],
  ["path_invalid", 3],
  ["platform_unsupported", 4],
  ["protocol_invalid", 5],
  ["resource_exhausted", 6],
]);

const cleanupProofCodec = makeProcessHostEnumCodec<ProcessHostCleanupProof>([
  ["cleanup_unknown", 1],
  ["cooperative_group_complete", 2],
  ["linux_cgroup_empty", 3],
  ["windows_job_empty", 4],
  ["cooperative_known_descendants_absent", 5],
]);

const signalCodec = makeProcessHostEnumCodec<ProcessHostSignal>([
  ["none", 0],
  ["sigabrt", 1],
  ["sighup", 2],
  ["sigint", 3],
  ["sigkill", 4],
  ["sigquit", 5],
  ["sigterm", 6],
  ["unknown", PROCESS_HOST_MAXIMUM_U16],
]);

const terminalSignalCodec = makeProcessHostEnumCodec<ProcessHostTerminalSignal>(
  [
    ["hangup", 1],
    ["interrupt", 2],
    ["terminate", 3],
  ],
);

const terminalOperationCodec = makeProcessHostEnumCodec<
  ProcessHostTerminalAcknowledgement["operation"]
>([
  ["write", 1],
  ["resize", 2],
  ["signal", 3],
  ["close", 4],
]);

const writeTerminalIdentity = (
  writer: ProcessHostPayloadWriter,
  identity: ProcessHostTerminalIdentity,
): void => {
  if (
    identity.generation < 1 ||
    identity.nativeOperationSequence < 1 ||
    identity.nativeOperationSequence > 2_147_483_647
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  writer.string16(
    identity.terminalId,
    processResourcePolicy.maximumIdentifierBytes,
  );
  writer.u16(identity.generation);
  writer.u32(identity.nativeOperationSequence);
};

const readTerminalIdentity = (
  reader: ProcessHostPayloadReader,
): ProcessHostTerminalIdentity => {
  const terminalId = reader.string16(
    processResourcePolicy.maximumIdentifierBytes,
  );
  const generation = reader.u16();
  const nativeOperationSequence = reader.u32();
  if (
    generation < 1 ||
    nativeOperationSequence < 1 ||
    nativeOperationSequence > 2_147_483_647
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return { generation, nativeOperationSequence, terminalId };
};

const requireSha256 = (sha256: string): Buffer => {
  if (!/^[0-9a-f]{64}$/u.test(sha256)) {
    throw failProcessHostProtocol("message_invalid");
  }
  return Buffer.from(sha256, "hex");
};

const requireTerminalViewport = (columns: number, rows: number) => {
  if (
    !Number.isSafeInteger(columns) ||
    columns < MIN_TERMINAL_COLUMNS ||
    columns > MAX_TERMINAL_COLUMNS ||
    !Number.isSafeInteger(rows) ||
    rows < MIN_TERMINAL_ROWS ||
    rows > MAX_TERMINAL_ROWS
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return { columns, rows };
};

type TerminalNodeMessage = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.terminalClose
      | typeof processHostMessageType.terminalResize
      | typeof processHostMessageType.terminalSignal
      | typeof processHostMessageType.terminalWrite;
  }
>;

type TerminalWriteBody = Extract<
  TerminalNodeMessage,
  { readonly type: typeof processHostMessageType.terminalWrite }
>["body"];

const encodeTerminalWrite = (
  writer: ProcessHostPayloadWriter,
  body: TerminalWriteBody,
): void => {
  if (
    body.byteLength !== body.bytes.byteLength ||
    body.byteLength < 1 ||
    body.byteLength > processResourcePolicy.maximumInteractiveDataChunkBytes ||
    body.inputSequence < 1 ||
    body.inputSequence > 2_147_483_647 ||
    createHash("sha256").update(body.bytes).digest("hex") !== body.sha256
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  writer.string16(body.inputId, processResourcePolicy.maximumIdentifierBytes);
  writer.u32(body.inputSequence);
  writer.u32(body.byteLength);
  writer.bytes(requireSha256(body.sha256), 32);
  writer.bytes(
    body.bytes,
    processResourcePolicy.maximumInteractiveDataChunkBytes,
  );
};

const encodeTerminalNodePayload = (message: TerminalNodeMessage): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writeTerminalIdentity(writer, message.body);
  switch (message.type) {
    case processHostMessageType.terminalClose:
      break;
    case processHostMessageType.terminalResize: {
      const viewport = requireTerminalViewport(
        message.body.columns,
        message.body.rows,
      );
      writer.u16(viewport.columns);
      writer.u16(viewport.rows);
      break;
    }
    case processHostMessageType.terminalSignal:
      writer.u16(terminalSignalCodec.encode(message.body.signal));
      break;
    case processHostMessageType.terminalWrite:
      encodeTerminalWrite(writer, message.body);
      break;
  }
  return writer.finish();
};

const encodeTerminalWriteAcknowledgement = (
  writer: ProcessHostPayloadWriter,
  body: Extract<
    ProcessHostTerminalAcknowledgement,
    { readonly operation: "write" }
  >,
): void => {
  requireValidWriteAcknowledgement(body);
  writer.string16(body.inputId, processResourcePolicy.maximumIdentifierBytes);
  writer.u32(body.inputSequence);
  writer.u32(body.byteLength);
  writer.bytes(requireSha256(body.sha256), 32);
  writer.u32(body.acceptedBytes);
};

const encodeTerminalAcknowledgementPayload = (
  body: ProcessHostTerminalAcknowledgement,
): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writeTerminalIdentity(writer, body);
  writer.u16(terminalOperationCodec.encode(body.operation));
  switch (body.operation) {
    case "write":
      encodeTerminalWriteAcknowledgement(writer, body);
      break;
    case "resize": {
      const viewport = requireTerminalViewport(body.columns, body.rows);
      writer.u16(viewport.columns);
      writer.u16(viewport.rows);
      break;
    }
    case "signal":
      writer.u16(terminalSignalCodec.encode(body.signal));
      break;
    case "close":
      writer.u16(cleanupProofCodec.encode(body.cleanup));
      break;
  }
  return writer.finish();
};

const encodeFixedU16 = (value: number): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writer.u16(value);
  return writer.finish();
};

const encodeExitPayload = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.exit }
  >["body"],
): Buffer => {
  const hasCode = body.code !== null;
  if (hasCode === (body.signal !== "none")) {
    throw failProcessHostProtocol("message_invalid");
  }
  const writer = new ProcessHostPayloadWriter();
  writer.u16(hasCode ? 1 : 0);
  writer.u16(signalCodec.encode(body.signal));
  writer.u32(body.code ?? 0);
  return writer.finish();
};

const encodeFailurePayload = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.failed }
  >["body"],
): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writer.u16(failurePhaseCodec.encode(body.phase));
  writer.u16(failureCodeCodec.encode(body.code));
  writer.string16(body.diagnostic, PROCESS_HOST_MAX_DIAGNOSTIC_BYTES, true);
  return writer.finish();
};

const encodePreparedPayload = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.prepared }
  >["body"],
): Buffer => {
  if (
    body.receipt.byteLength !== PROCESS_HOST_NONCE_BYTES ||
    !validProcessHostTierForTarget(body.targetTriple, body.selectedTier) ||
    !validProcessHostCapabilityForTier(body.capabilityBitmap, body.selectedTier)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  const writer = new ProcessHostPayloadWriter();
  writer.u16(encodeProcessHostTargetTriple(body.targetTriple));
  writer.u16(encodeProcessHostTier(body.selectedTier));
  writer.u64(body.capabilityBitmap);
  writer.bytes(body.receipt, PROCESS_HOST_NONCE_BYTES);
  return writer.finish();
};

const requireLeaseMilliseconds = (milliseconds: number): number => {
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < processResourcePolicy.helperLeaseMinimumMilliseconds ||
    milliseconds > processResourcePolicy.helperLeaseMaximumMilliseconds
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return milliseconds;
};

const encodeLeasePayload = (body: ProcessHostLease): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writer.u32(requireLeaseMilliseconds(body.milliseconds));
  writer.bytes(
    copyBoundedProcessHostBytes(
      body.token,
      PROCESS_HOST_LEASE_TOKEN_BYTES,
      PROCESS_HOST_LEASE_TOKEN_BYTES,
    ),
  );
  return writer.finish();
};

const encodeAttachedPayload = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.attached }
  >["body"],
): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writer.u64(body.stdoutBytes);
  writer.u64(body.stderrBytes);
  return writer.finish();
};

/** Bit 0 of the flags byte of ATTACHED_REPLAY: the frame indexes are stable. */
const ATTACHED_REPLAY_STABLE = 1;

const encodeAttachedReplayPayload = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.attachedReplay }
  >["body"],
): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writer.u64(body.stdoutBytes);
  writer.u64(body.stderrBytes);
  writer.u64(body.firstFrameIndex);
  writer.u8(body.stable ? ATTACHED_REPLAY_STABLE : 0);
  return writer.finish();
};

type NodeProcessHostMessage = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.attach
      | typeof processHostMessageType.attachReplay
      | typeof processHostMessageType.launch
      | typeof processHostMessageType.lease
      | typeof processHostMessageType.start
      | typeof processHostMessageType.stdinClose
      | typeof processHostMessageType.stdinData
      | typeof processHostMessageType.terminalClose
      | typeof processHostMessageType.terminalResize
      | typeof processHostMessageType.terminalSignal
      | typeof processHostMessageType.terminalWrite
      | typeof processHostMessageType.terminate;
  }
>;

type HostProcessHostMessage = Exclude<
  ProcessHostMessage,
  NodeProcessHostMessage
>;

type ProcessHostFrameFor<TType extends ProcessHostMessageType> = Extract<
  ProcessHostFrame,
  { readonly type: TType }
>;

type NodeProcessHostFrame = ProcessHostFrameFor<NodeProcessHostMessage["type"]>;

type HostProcessHostFrame = ProcessHostFrameFor<HostProcessHostMessage["type"]>;

const hostMessageTypes = new Set<ProcessHostMessageType>([
  processHostMessageType.attached,
  processHostMessageType.attachedReplay,
  processHostMessageType.cleanup,
  processHostMessageType.exit,
  processHostMessageType.failed,
  processHostMessageType.prepared,
  processHostMessageType.snapshot,
  processHostMessageType.started,
  processHostMessageType.stderrData,
  processHostMessageType.stdoutData,
  processHostMessageType.terminalAcknowledged,
]);

const isHostMessage = (
  message: ProcessHostMessage,
): message is HostProcessHostMessage => hostMessageTypes.has(message.type);

const isHostFrame = (frame: ProcessHostFrame): frame is HostProcessHostFrame =>
  hostMessageTypes.has(frame.type);

const encodeNodeMessagePayload = (message: NodeProcessHostMessage): Buffer => {
  switch (message.type) {
    case processHostMessageType.attach:
    case processHostMessageType.attachReplay:
      return copyBoundedProcessHostBytes(
        message.body.token,
        PROCESS_HOST_LEASE_TOKEN_BYTES,
        PROCESS_HOST_LEASE_TOKEN_BYTES,
      );
    case processHostMessageType.launch:
      return encodeProcessHostLaunchPayload(message.body);
    case processHostMessageType.lease:
      return encodeLeasePayload(message.body);
    case processHostMessageType.start:
    case processHostMessageType.stdinClose:
      return Buffer.alloc(0);
    case processHostMessageType.stdinData:
      return encodeDataPayload(message.body);
    case processHostMessageType.terminate:
      return encodeFixedU16(terminationReasonCodec.encode(message.body));
    case processHostMessageType.terminalClose:
    case processHostMessageType.terminalResize:
    case processHostMessageType.terminalSignal:
    case processHostMessageType.terminalWrite:
      return encodeTerminalNodePayload(message);
  }
};

const encodeStartedPayload = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.started }
  >["body"],
): Buffer => {
  const writer = new ProcessHostPayloadWriter();
  writer.u64(body.monotonicTimeNanoseconds);
  writer.u16(body.terminal === undefined ? 0 : 1);
  if (body.terminal !== undefined) {
    writeTerminalIdentity(writer, body.terminal);
  }
  return writer.finish();
};

const encodeHostMessagePayload = (message: HostProcessHostMessage): Buffer => {
  switch (message.type) {
    case processHostMessageType.attached:
      return encodeAttachedPayload(message.body);
    case processHostMessageType.attachedReplay:
      return encodeAttachedReplayPayload(message.body);
    case processHostMessageType.cleanup:
      return encodeFixedU16(cleanupProofCodec.encode(message.body));
    case processHostMessageType.exit:
      return encodeExitPayload(message.body);
    case processHostMessageType.failed:
      return encodeFailurePayload(message.body);
    case processHostMessageType.prepared:
      return encodePreparedPayload(message.body);
    case processHostMessageType.snapshot:
      return encodeProcessHostSnapshotPayload(message.body);
    case processHostMessageType.started:
      return encodeStartedPayload(message.body);
    case processHostMessageType.terminalAcknowledged:
      return encodeTerminalAcknowledgementPayload(message.body);
    case processHostMessageType.stderrData:
    case processHostMessageType.stdoutData:
      return encodeDataPayload(message.body);
  }
};

const encodeDataPayload = (body: Uint8Array): Buffer => {
  if (body.byteLength === 0) throw failProcessHostProtocol("message_invalid");
  return copyBoundedProcessHostBytes(
    body,
    processResourcePolicy.maximumDataChunkBytes,
  );
};

const encodeMessagePayload = (message: ProcessHostMessage): Buffer =>
  isHostMessage(message)
    ? encodeHostMessagePayload(message)
    : encodeNodeMessagePayload(message);

const decodeWithReader = <TValue>(
  payload: Uint8Array,
  decode: (reader: ProcessHostPayloadReader) => TValue,
  ownership: "borrowed" | "owned" = "borrowed",
): TValue => {
  const reader = new ProcessHostPayloadReader(payload, ownership);
  const value = decode(reader);
  reader.finish();
  return value;
};

type DecodeWithReader = <TValue>(
  payload: Uint8Array,
  decode: (reader: ProcessHostPayloadReader) => TValue,
) => TValue;

const decodeBorrowedWithReader: DecodeWithReader = (payload, decode) =>
  decodeWithReader(payload, decode, "borrowed");

const decodeOwnedWithReader: DecodeWithReader = (payload, decode) =>
  decodeWithReader(payload, decode, "owned");

const decodeWithOwnership = (
  ownership: "borrowed" | "owned",
): DecodeWithReader =>
  ownership === "owned" ? decodeOwnedWithReader : decodeBorrowedWithReader;

const decodeDataPayload = (
  payload: Uint8Array,
  maximumBytes = processResourcePolicy.maximumDataChunkBytes,
): Buffer => {
  if (payload.byteLength === 0 || payload.byteLength > maximumBytes) {
    throw failProcessHostProtocol("message_invalid");
  }
  return Buffer.from(payload);
};

/**
 * Decodes a helper's output chunk up to the largest size any tier launches
 * with; the sequence applies the tier's own limit.
 */
const decodeOutputPayload = (payload: Uint8Array): Buffer =>
  decodeDataPayload(
    payload,
    processResourcePolicy.maximumInteractiveDataChunkBytes,
  );

const decodeExitPayload = (
  reader: ProcessHostPayloadReader,
): Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.exit }
>["body"] => {
  const hasCode = reader.u16();
  const signal = signalCodec.decode(reader.u16());
  const rawCode = reader.u32();
  if (
    (hasCode !== 0 && hasCode !== 1) ||
    (hasCode === 0 && (rawCode !== 0 || signal === "none")) ||
    (hasCode === 1 && signal !== "none")
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return { code: hasCode === 1 ? rawCode : nullExitCode, signal };
};

const decodeFailurePayload = (
  reader: ProcessHostPayloadReader,
): Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.failed }
>["body"] => {
  const phase = failurePhaseCodec.decode(reader.u16());
  const code = failureCodeCodec.decode(reader.u16());
  const diagnostic = reader.string16(PROCESS_HOST_MAX_DIAGNOSTIC_BYTES, true);
  return { code, diagnostic, phase };
};

const decodePreparedPayload = (
  reader: ProcessHostPayloadReader,
): Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.prepared }
>["body"] => {
  const targetTriple = decodeProcessHostTargetTriple(reader.u16());
  const selectedTier = decodeProcessHostTier(reader.u16());
  const capabilityBitmap = reader.u64();
  const receipt = reader.bytes(PROCESS_HOST_NONCE_BYTES);
  if (
    !validProcessHostTierForTarget(targetTriple, selectedTier) ||
    !validProcessHostCapabilityForTier(capabilityBitmap, selectedTier)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return { capabilityBitmap, receipt, selectedTier, targetTriple };
};

type TerminalNodeFrame = Extract<
  NodeProcessHostFrame,
  {
    readonly type:
      | typeof processHostMessageType.terminalClose
      | typeof processHostMessageType.terminalResize
      | typeof processHostMessageType.terminalSignal
      | typeof processHostMessageType.terminalWrite;
  }
>;

const decodeTerminalNodeMessage = (
  frame: TerminalNodeFrame,
  reader: ProcessHostPayloadReader,
): ProcessHostMessage => {
  const identity = readTerminalIdentity(reader);
  switch (frame.type) {
    case processHostMessageType.terminalClose:
      return { body: identity, type: frame.type };
    case processHostMessageType.terminalResize: {
      const viewport = requireTerminalViewport(reader.u16(), reader.u16());
      return {
        body: { ...identity, ...viewport },
        type: frame.type,
      };
    }
    case processHostMessageType.terminalSignal:
      return {
        body: {
          ...identity,
          signal: terminalSignalCodec.decode(reader.u16()),
        },
        type: frame.type,
      };
    case processHostMessageType.terminalWrite:
      return {
        body: decodeTerminalWriteBody(reader, identity),
        type: frame.type,
      };
  }
};

const decodeTerminalNodePayload = (
  frame: TerminalNodeFrame,
): ProcessHostMessage =>
  decodeWithReader(frame.payload, (reader) =>
    decodeTerminalNodeMessage(frame, reader),
  );

const decodeTerminalWriteBody = (
  reader: ProcessHostPayloadReader,
  identity: ProcessHostTerminalIdentity,
): TerminalWriteBody => {
  const inputId = reader.string16(processResourcePolicy.maximumIdentifierBytes);
  const inputSequence = reader.u32();
  const byteLength = reader.u32();
  const sha256 = reader.bytes(32).toString("hex");
  const bytes = reader.bytes(byteLength);
  if (
    inputSequence < 1 ||
    inputSequence > 2_147_483_647 ||
    byteLength < 1 ||
    byteLength > processResourcePolicy.maximumInteractiveDataChunkBytes ||
    createHash("sha256").update(bytes).digest("hex") !== sha256
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return { ...identity, byteLength, bytes, inputId, inputSequence, sha256 };
};

const decodeWriteAcknowledgement = (
  reader: ProcessHostPayloadReader,
  identity: ProcessHostTerminalIdentity,
): Extract<
  ProcessHostTerminalAcknowledgement,
  { readonly operation: "write" }
> => {
  const inputId = reader.string16(processResourcePolicy.maximumIdentifierBytes);
  const inputSequence = reader.u32();
  const byteLength = reader.u32();
  const sha256 = reader.bytes(32).toString("hex");
  const acceptedBytes = reader.u32();
  requireValidWriteAcknowledgement({
    acceptedBytes,
    byteLength,
    inputSequence,
  });
  return {
    ...identity,
    acceptedBytes,
    byteLength,
    inputId,
    inputSequence,
    operation: "write",
    sha256,
  };
};

const requireValidWriteAcknowledgement = (input: {
  readonly acceptedBytes: number;
  readonly byteLength: number;
  readonly inputSequence: number;
}): void => {
  if (
    input.inputSequence < 1 ||
    input.inputSequence > 2_147_483_647 ||
    input.byteLength < 1 ||
    input.byteLength > processResourcePolicy.maximumInteractiveDataChunkBytes ||
    input.acceptedBytes !== input.byteLength
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
};

const decodeTerminalAcknowledgementPayload = (
  reader: ProcessHostPayloadReader,
): ProcessHostTerminalAcknowledgement => {
  const identity = readTerminalIdentity(reader);
  const operation = terminalOperationCodec.decode(reader.u16());
  switch (operation) {
    case "write":
      return decodeWriteAcknowledgement(reader, identity);
    case "resize": {
      const viewport = requireTerminalViewport(reader.u16(), reader.u16());
      return {
        ...identity,
        operation,
        ...viewport,
      };
    }
    case "signal":
      return {
        ...identity,
        operation,
        signal: terminalSignalCodec.decode(reader.u16()),
      };
    case "close":
      return {
        ...identity,
        cleanup: cleanupProofCodec.decode(reader.u16()),
        operation,
      };
  }
};

type EmptyNodeMessage = Extract<
  NodeProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.start
      | typeof processHostMessageType.stdinClose;
  }
>;

const decodeEmptyNodeMessage = (
  frame: ProcessHostFrameFor<EmptyNodeMessage["type"]>,
): EmptyNodeMessage =>
  decodeWithReader(frame.payload, () => ({ type: frame.type }));

const decodeAttachMessage = (
  frame: ProcessHostFrameFor<
    | typeof processHostMessageType.attach
    | typeof processHostMessageType.attachReplay
  >,
): Extract<
  NodeProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.attach
      | typeof processHostMessageType.attachReplay;
  }
> =>
  decodeWithReader(frame.payload, (reader) => ({
    body: { token: reader.bytes(PROCESS_HOST_LEASE_TOKEN_BYTES) },
    type: frame.type,
  }));

const decodeLeaseMessage = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.lease>,
): Extract<
  NodeProcessHostMessage,
  { readonly type: typeof processHostMessageType.lease }
> =>
  decodeWithReader(frame.payload, (reader) => ({
    body: {
      milliseconds: requireLeaseMilliseconds(reader.u32()),
      token: reader.bytes(PROCESS_HOST_LEASE_TOKEN_BYTES),
    },
    type: processHostMessageType.lease,
  }));

const decodeTerminateMessage = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.terminate>,
): Extract<
  NodeProcessHostMessage,
  { readonly type: typeof processHostMessageType.terminate }
> =>
  decodeWithReader(frame.payload, (reader) => ({
    body: terminationReasonCodec.decode(reader.u16()),
    type: processHostMessageType.terminate,
  }));

const decodeNodeMessagePayload = (
  frame: NodeProcessHostFrame,
): ProcessHostMessage => {
  switch (frame.type) {
    case processHostMessageType.attach:
    case processHostMessageType.attachReplay:
      return decodeAttachMessage(frame);
    case processHostMessageType.launch:
      return {
        body: decodeProcessHostLaunchPayload(frame.payload),
        type: frame.type,
      };
    case processHostMessageType.lease:
      return decodeLeaseMessage(frame);
    case processHostMessageType.start:
    case processHostMessageType.stdinClose:
      return decodeEmptyNodeMessage(frame);
    case processHostMessageType.stdinData:
      return { body: decodeDataPayload(frame.payload), type: frame.type };
    case processHostMessageType.terminate:
      return decodeTerminateMessage(frame);
    case processHostMessageType.terminalClose:
    case processHostMessageType.terminalResize:
    case processHostMessageType.terminalSignal:
    case processHostMessageType.terminalWrite:
      return decodeTerminalNodePayload(frame);
  }
};

const decodeStartedPayload = (
  reader: ProcessHostPayloadReader,
): Extract<
  HostProcessHostMessage,
  { readonly type: typeof processHostMessageType.started }
>["body"] => {
  const monotonicTimeNanoseconds = reader.u64();
  const hasTerminal = reader.u16();
  if (hasTerminal !== 0 && hasTerminal !== 1) {
    throw failProcessHostProtocol("message_invalid");
  }
  return {
    monotonicTimeNanoseconds,
    ...(hasTerminal === 1 ? { terminal: readTerminalIdentity(reader) } : {}),
  };
};

const decodeSnapshotMessage = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.snapshot>,
  decode: DecodeWithReader,
  ownership: "borrowed" | "owned",
): Extract<
  HostProcessHostMessage,
  { readonly type: typeof processHostMessageType.snapshot }
> =>
  decode(frame.payload, (reader) => ({
    body: decodeProcessHostSnapshotPayload(reader, ownership === "owned"),
    type: processHostMessageType.snapshot,
  }));

type HostTerminalMessage = Extract<
  HostProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.cleanup
      | typeof processHostMessageType.exit
      | typeof processHostMessageType.failed;
  }
>;

type HostTerminalFrame = ProcessHostFrameFor<HostTerminalMessage["type"]>;
type HostActiveFrame = ProcessHostFrameFor<
  Exclude<HostProcessHostMessage, HostTerminalMessage>["type"]
>;

const hostTerminalMessageTypes = new Set<ProcessHostMessageType>([
  processHostMessageType.cleanup,
  processHostMessageType.exit,
  processHostMessageType.failed,
]);

const isHostTerminalFrame = (
  frame: HostProcessHostFrame,
): frame is HostTerminalFrame => hostTerminalMessageTypes.has(frame.type);

const decodeHostTerminalMessagePayload = (
  frame: HostTerminalFrame,
  ownership: "borrowed" | "owned",
): HostTerminalMessage => {
  const decode = decodeWithOwnership(ownership);
  switch (frame.type) {
    case processHostMessageType.cleanup:
      return decode(frame.payload, (reader) => ({
        body: cleanupProofCodec.decode(reader.u16()),
        type: processHostMessageType.cleanup,
      }));
    case processHostMessageType.exit:
      return decode(frame.payload, (reader) => ({
        body: decodeExitPayload(reader),
        type: processHostMessageType.exit,
      }));
    case processHostMessageType.failed:
      return decode(frame.payload, (reader) => ({
        body: decodeFailurePayload(reader),
        type: processHostMessageType.failed,
      }));
  }
};

const decodeAttachedMessage = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.attached>,
  decode: DecodeWithReader,
): Extract<
  HostProcessHostMessage,
  { readonly type: typeof processHostMessageType.attached }
> =>
  decode(frame.payload, (reader) => {
    // The wire order is stdout, then stderr; an object literal would read in key order.
    const stdoutBytes = reader.u64();
    const stderrBytes = reader.u64();
    return {
      body: { stderrBytes, stdoutBytes },
      type: processHostMessageType.attached,
    };
  });

/**
 * The wire order is stdout, stderr, first frame index, flags; an object
 * literal would read in key order. A flag bit this release does not know fails
 * the frame closed.
 */
const decodeAttachedReplayMessage = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.attachedReplay>,
  decode: DecodeWithReader,
): Extract<
  HostProcessHostMessage,
  { readonly type: typeof processHostMessageType.attachedReplay }
> =>
  decode(frame.payload, (reader) => {
    const stdoutBytes = reader.u64();
    const stderrBytes = reader.u64();
    const firstFrameIndex = reader.u64();
    const flags = reader.u8();
    if ((flags & ~ATTACHED_REPLAY_STABLE) !== 0) {
      throw failProcessHostProtocol("message_invalid");
    }
    return {
      body: {
        firstFrameIndex,
        stable: (flags & ATTACHED_REPLAY_STABLE) !== 0,
        stderrBytes,
        stdoutBytes,
      },
      type: processHostMessageType.attachedReplay,
    };
  });

const decodeStartedMessage = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.started>,
  decode: DecodeWithReader,
): Extract<
  HostProcessHostMessage,
  { readonly type: typeof processHostMessageType.started }
> =>
  decode(frame.payload, (reader) => ({
    body: decodeStartedPayload(reader),
    type: processHostMessageType.started,
  }));

const decodeHostActiveMessagePayload = (
  frame: HostActiveFrame,
  ownership: "borrowed" | "owned",
): Exclude<HostProcessHostMessage, HostTerminalMessage> => {
  const decode = decodeWithOwnership(ownership);
  switch (frame.type) {
    case processHostMessageType.attached:
      return decodeAttachedMessage(frame, decode);
    case processHostMessageType.attachedReplay:
      return decodeAttachedReplayMessage(frame, decode);
    case processHostMessageType.prepared:
      return decode(frame.payload, (reader) => ({
        body: decodePreparedPayload(reader),
        type: processHostMessageType.prepared,
      }));
    case processHostMessageType.snapshot:
      return decodeSnapshotMessage(frame, decode, ownership);
    case processHostMessageType.started:
      return decodeStartedMessage(frame, decode);
    case processHostMessageType.terminalAcknowledged:
      return decode(frame.payload, (reader) => ({
        body: decodeTerminalAcknowledgementPayload(reader),
        type: processHostMessageType.terminalAcknowledged,
      }));
    case processHostMessageType.stderrData:
    case processHostMessageType.stdoutData:
      return { body: decodeOutputPayload(frame.payload), type: frame.type };
  }
};

const decodeHostMessagePayload = (
  frame: HostProcessHostFrame,
  ownership: "borrowed" | "owned",
): HostProcessHostMessage =>
  isHostTerminalFrame(frame)
    ? decodeHostTerminalMessagePayload(frame, ownership)
    : decodeHostActiveMessagePayload(frame, ownership);

const decodeProcessHostFrameMessageWithOwnership = (
  frame: ProcessHostFrame,
  ownership: "borrowed" | "owned",
): ProcessHostMessage =>
  isHostFrame(frame)
    ? decodeHostMessagePayload(frame, ownership)
    : decodeNodeMessagePayload(frame);

export const decodeProcessHostFrameMessage = (
  frame: ProcessHostFrame,
): ProcessHostMessage =>
  decodeProcessHostFrameMessageWithOwnership(frame, "borrowed");

export const decodeOwnedProcessHostFrameMessage = (
  frame: ProcessHostFrame,
): ProcessHostMessage =>
  decodeProcessHostFrameMessageWithOwnership(frame, "owned");

export const decodeOwnedProcessHostSnapshotFramePayload = (
  frame: ProcessHostFrameFor<typeof processHostMessageType.snapshot>,
): ProcessHostSnapshotPayload =>
  decodeWithReader(
    frame.payload,
    (reader) => decodeProcessHostSnapshotPayload(reader, true),
    "owned",
  );

export const encodeProcessHostMessage = (
  nonce: Uint8Array,
  message: ProcessHostMessage,
): Buffer =>
  encodeProcessHostFrame({
    nonce,
    payload: encodeMessagePayload(message),
    type: message.type,
  });

export const decodeProcessHostMessage = (
  input: Uint8Array,
): { readonly message: ProcessHostMessage; readonly nonce: Uint8Array } => {
  const frame = decodeProcessHostFrame(input);
  return { message: decodeProcessHostFrameMessage(frame), nonce: frame.nonce };
};

const preparedReceiptDomain = Buffer.from(
  "maia.process-host/v3/prepared\0",
  "ascii",
);

export const makeProcessHostPreparedReceipt = (
  nonce: Uint8Array,
  launchPayload: Uint8Array,
): Buffer => {
  const boundedNonce = copyBoundedProcessHostBytes(
    nonce,
    PROCESS_HOST_NONCE_BYTES,
    PROCESS_HOST_NONCE_BYTES,
  );
  const boundedLaunch = copyBoundedProcessHostBytes(
    launchPayload,
    PROCESS_HOST_MAX_PAYLOAD_BYTES,
  );
  return createHash("sha256")
    .update(preparedReceiptDomain)
    .update(boundedNonce)
    .update(boundedLaunch)
    .digest();
};
