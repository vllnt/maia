import { timingSafeEqual } from "node:crypto";

import {
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_MAXIMUM_U16,
  PROCESS_HOST_MAXIMUM_U32,
  PROCESS_HOST_MAXIMUM_U64,
  PROCESS_HOST_NONCE_BYTES,
  PROCESS_HOST_PROTOCOL_MAGIC,
  PROCESS_HOST_PROTOCOL_VERSION,
  type ProcessHostFrame,
  type ProcessHostMessageType,
  processHostMessageType,
  ProcessHostProtocolError,
  type ProcessHostProtocolFailureReason,
} from "./contract.js";

export const failProcessHostProtocol = (
  reason: ProcessHostProtocolFailureReason,
): ProcessHostProtocolError => new ProcessHostProtocolError(reason);

const messageTypes = new Set<number>(Object.values(processHostMessageType));
const processHostMagicHigh = PROCESS_HOST_PROTOCOL_MAGIC.readUInt32BE(0);
const processHostMagicLow = PROCESS_HOST_PROTOCOL_MAGIC.readUInt32BE(4);

const isMessageType = (value: number): value is ProcessHostMessageType =>
  messageTypes.has(value);

export const processHostBytesEqual = (
  left: Uint8Array,
  right: Uint8Array,
): boolean =>
  left.byteLength === right.byteLength && timingSafeEqual(left, right);

export const copyBoundedProcessHostBytes = (
  value: Uint8Array,
  maximumBytes: number,
  exactBytes?: number,
): Buffer => {
  if (
    value.byteLength > maximumBytes ||
    (exactBytes !== undefined && value.byteLength !== exactBytes)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return Buffer.from(value);
};

export const encodeProcessHostFrame = (frame: ProcessHostFrame): Buffer => {
  if (!isMessageType(frame.type))
    throw failProcessHostProtocol("frame_invalid");
  const nonce = copyBoundedProcessHostBytes(
    frame.nonce,
    PROCESS_HOST_NONCE_BYTES,
    PROCESS_HOST_NONCE_BYTES,
  );
  const payload = copyBoundedProcessHostBytes(
    frame.payload,
    PROCESS_HOST_MAX_PAYLOAD_BYTES,
  );
  const encoded = Buffer.alloc(
    PROCESS_HOST_FRAME_HEADER_BYTES + payload.length,
  );
  PROCESS_HOST_PROTOCOL_MAGIC.copy(encoded, 0);
  encoded.writeUInt16BE(PROCESS_HOST_PROTOCOL_VERSION, 8);
  encoded.writeUInt16BE(frame.type, 10);
  encoded.writeUInt32BE(payload.length, 12);
  nonce.copy(encoded, 16);
  payload.copy(encoded, PROCESS_HOST_FRAME_HEADER_BYTES);
  return encoded;
};

const validateFrameInputLength = (input: Uint8Array): void => {
  if (input.byteLength < PROCESS_HOST_FRAME_HEADER_BYTES) {
    throw failProcessHostProtocol("frame_invalid");
  }
  if (
    input.byteLength >
    PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES
  ) {
    throw failProcessHostProtocol("frame_limit");
  }
};

const decodeFrameType = (
  frame: Buffer,
  expected?: ProcessHostMessageType,
): ProcessHostMessageType => {
  if (
    frame.readUInt32BE(0) !== processHostMagicHigh ||
    frame.readUInt32BE(4) !== processHostMagicLow
  ) {
    throw failProcessHostProtocol("frame_invalid");
  }
  if (frame.readUInt16BE(8) !== PROCESS_HOST_PROTOCOL_VERSION) {
    throw failProcessHostProtocol("frame_invalid");
  }
  const type = frame.readUInt16BE(10);
  if (!isMessageType(type) || (expected !== undefined && type !== expected)) {
    throw failProcessHostProtocol("frame_invalid");
  }
  return type;
};

/** A decoded frame whose nonce and payload view the buffer that held it. */
type ProcessHostFrameView = {
  readonly nonce: Buffer;
  readonly payload: Buffer;
  readonly type: ProcessHostMessageType;
};

const decodeProcessHostFrameBuffer = (
  frame: Buffer,
  expected?: ProcessHostMessageType,
): ProcessHostFrameView => {
  const type = decodeFrameType(frame, expected);
  const payloadLength = frame.readUInt32BE(12);
  if (payloadLength > PROCESS_HOST_MAX_PAYLOAD_BYTES) {
    throw failProcessHostProtocol("frame_limit");
  }
  if (frame.byteLength !== PROCESS_HOST_FRAME_HEADER_BYTES + payloadLength) {
    throw failProcessHostProtocol("frame_invalid");
  }
  return {
    nonce: frame.subarray(16, PROCESS_HOST_FRAME_HEADER_BYTES),
    payload: frame.subarray(PROCESS_HOST_FRAME_HEADER_BYTES),
    type,
  };
};

export const decodeOwnedProcessHostFrame = (
  input: Buffer,
): ProcessHostFrame => {
  validateFrameInputLength(input);
  return decodeProcessHostFrameBuffer(input);
};

/** Decodes a frame of the expected type, and refuses a frame of any other. */
export const decodeOwnedProcessHostFrameOfType = (
  input: Buffer,
  expected: ProcessHostMessageType,
): ProcessHostFrameView => {
  validateFrameInputLength(input);
  return decodeProcessHostFrameBuffer(input, expected);
};

export const decodeProcessHostFrame = (input: Uint8Array): ProcessHostFrame => {
  validateFrameInputLength(input);
  return decodeProcessHostFrameBuffer(Buffer.from(input));
};

export class ProcessHostPayloadWriter {
  readonly #parts: Buffer[] = [];
  #size = 0;

  bytes(
    value: Uint8Array,
    maximumBytes = PROCESS_HOST_MAX_PAYLOAD_BYTES,
  ): void {
    const copied = copyBoundedProcessHostBytes(value, maximumBytes);
    this.#append(copied);
  }

  finish(): Buffer {
    if (this.#size > PROCESS_HOST_MAX_PAYLOAD_BYTES) {
      throw failProcessHostProtocol("frame_limit");
    }
    return Buffer.concat(this.#parts, this.#size);
  }

  string16(value: string, maximumBytes: number, allowEmpty = false): void {
    const encoded = encodeText(value, maximumBytes, allowEmpty);
    if (encoded.byteLength > PROCESS_HOST_MAXIMUM_U16) {
      throw failProcessHostProtocol("message_invalid");
    }
    this.u16(encoded.byteLength);
    this.#append(encoded);
  }

  string32(value: string, maximumBytes: number, allowEmpty = false): void {
    const encoded = encodeText(value, maximumBytes, allowEmpty);
    this.u32(encoded.byteLength);
    this.#append(encoded);
  }

  u8(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > 255) {
      throw failProcessHostProtocol("message_invalid");
    }
    this.#append(Buffer.of(value));
  }

  u16(value: number): void {
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > PROCESS_HOST_MAXIMUM_U16
    ) {
      throw failProcessHostProtocol("message_invalid");
    }
    const encoded = Buffer.allocUnsafe(2);
    encoded.writeUInt16BE(value);
    this.#append(encoded);
  }

  u32(value: number): void {
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > PROCESS_HOST_MAXIMUM_U32
    ) {
      throw failProcessHostProtocol("message_invalid");
    }
    const encoded = Buffer.allocUnsafe(4);
    encoded.writeUInt32BE(value);
    this.#append(encoded);
  }

  u64(value: bigint | number): void {
    const bigint = typeof value === "number" ? BigInt(value) : value;
    if (
      bigint < 0n ||
      bigint > PROCESS_HOST_MAXIMUM_U64 ||
      (typeof value === "number" && !Number.isSafeInteger(value))
    ) {
      throw failProcessHostProtocol("message_invalid");
    }
    const encoded = Buffer.allocUnsafe(8);
    encoded.writeBigUInt64BE(bigint);
    this.#append(encoded);
  }

  #append(value: Buffer): void {
    this.#size += value.byteLength;
    if (this.#size > PROCESS_HOST_MAX_PAYLOAD_BYTES) {
      throw failProcessHostProtocol("frame_limit");
    }
    this.#parts.push(value);
  }
}

export class ProcessHostPayloadReader {
  #offset = 0;
  readonly #ownership: "borrowed" | "owned";
  readonly #payload: Buffer;

  constructor(
    payload: Uint8Array,
    ownership: "borrowed" | "owned" = "borrowed",
  ) {
    if (payload.byteLength > PROCESS_HOST_MAX_PAYLOAD_BYTES) {
      throw failProcessHostProtocol("frame_limit");
    }
    this.#payload =
      ownership === "owned" && Buffer.isBuffer(payload)
        ? payload
        : Buffer.from(payload);
    this.#ownership = ownership;
  }

  bytes(length: number): Buffer {
    this.#require(length);
    const value = Buffer.from(
      this.#payload.subarray(this.#offset, this.#offset + length),
    );
    this.#offset += length;
    return value;
  }

  ownedBytesView(length: number): Buffer {
    if (this.#ownership !== "owned") {
      throw failProcessHostProtocol("message_invalid");
    }
    this.#require(length);
    const value = this.#payload.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return value;
  }

  finish(): void {
    if (this.#offset !== this.#payload.byteLength) {
      throw failProcessHostProtocol("message_invalid");
    }
  }

  string16(maximumBytes: number, allowEmpty = false): string {
    return this.#text(this.u16(), maximumBytes, allowEmpty);
  }

  string32(maximumBytes: number, allowEmpty = false): string {
    return this.#text(this.u32(), maximumBytes, allowEmpty);
  }

  u8(): number {
    this.#require(1);
    const value = this.#payload.readUInt8(this.#offset);
    this.#offset += 1;
    return value;
  }

  u16(): number {
    this.#require(2);
    const value = this.#payload.readUInt16BE(this.#offset);
    this.#offset += 2;
    return value;
  }

  u32(): number {
    this.#require(4);
    const value = this.#payload.readUInt32BE(this.#offset);
    this.#offset += 4;
    return value;
  }

  u64(): bigint {
    this.#require(8);
    const value = this.#payload.readBigUInt64BE(this.#offset);
    this.#offset += 8;
    return value;
  }

  #require(length: number): void {
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      this.#offset + length > this.#payload.byteLength
    ) {
      throw failProcessHostProtocol("message_invalid");
    }
  }

  #text(length: number, maximumBytes: number, allowEmpty: boolean): string {
    if (length > maximumBytes || (!allowEmpty && length === 0)) {
      throw failProcessHostProtocol("message_invalid");
    }
    const bytes = this.bytes(length);
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw failProcessHostProtocol("text_invalid");
    }
    if (decoded.includes("\0")) throw failProcessHostProtocol("text_invalid");
    return decoded;
  }
}

const encodeText = (
  value: string,
  maximumBytes: number,
  allowEmpty: boolean,
): Buffer => {
  if (value.includes("\0")) throw failProcessHostProtocol("text_invalid");
  const encoded = Buffer.from(value, "utf8");
  if (new TextDecoder("utf-8", { fatal: true }).decode(encoded) !== value) {
    throw failProcessHostProtocol("text_invalid");
  }
  if (
    encoded.byteLength > maximumBytes ||
    (!allowEmpty && encoded.byteLength === 0)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  return encoded;
};

export const requireEncodedProcessHostValue = <TValue>(
  values: ReadonlyMap<TValue, number>,
  value: TValue,
): number => {
  const encoded = values.get(value);
  if (encoded === undefined) throw failProcessHostProtocol("message_invalid");
  return encoded;
};

export const makeProcessHostEnumCodec = <TValue extends string>(
  entries: readonly (readonly [TValue, number])[],
) => {
  const forward = new Map<TValue, number>(entries);
  const reverse = new Map<number, TValue>(
    entries.map(([value, id]) => [id, value]),
  );
  return {
    decode: (id: number): TValue => {
      const value = reverse.get(id);
      if (value === undefined) throw failProcessHostProtocol("message_invalid");
      return value;
    },
    encode: (value: TValue): number =>
      requireEncodedProcessHostValue(forward, value),
  };
};

export const processHostSafeNumber = (value: bigint): number => {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw failProcessHostProtocol("message_invalid");
  }
  return Number(value);
};
