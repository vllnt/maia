import { type PiRpcFailure, piRpcFailure } from "../contract/index.js";

const lineFeed = 10;
const carriageReturn = 13;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export const encodeStrictJsonlRecord = (
  value: unknown,
  maximumRecordBytes: number,
): Uint8Array => {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw piRpcFailure(
      "invalid_request",
      "The Pi RPC request cannot be encoded as JSON.",
    );
  }
  if (serialized === undefined) {
    throw piRpcFailure(
      "invalid_request",
      "The Pi RPC request cannot be encoded as a JSON record.",
    );
  }
  const record = Buffer.from(`${serialized}\n`, "utf8");
  if (record.byteLength > maximumRecordBytes) {
    throw piRpcFailure(
      "input_limit_exceeded",
      "The Pi RPC request exceeds the input-record byte limit.",
    );
  }
  return record;
};

/** Strict LF framing with fatal UTF-8 decoding and no readline dependency. */
export class StrictLfJsonlDecoder {
  #failed = false;
  #pending = Buffer.alloc(0);
  #pendingLength = 0;

  constructor(
    private readonly maximumRecordBytes: number,
    private readonly maximumRecordsPerChunk: number,
  ) {}

  accept(chunk: Uint8Array): readonly unknown[] {
    if (this.#failed) return [];
    const records: unknown[] = [];
    this.consume(Buffer.from(chunk), 0, records);
    return records;
  }

  finish(): void {
    if (this.#failed || this.#pendingLength === 0) return;
    this.fail(
      "protocol_invalid",
      "Pi RPC stdout ended with an unterminated JSONL record.",
    );
  }

  private append(bytes: Buffer): void {
    const nextLength = this.#pendingLength + bytes.byteLength;
    if (nextLength + 1 > this.maximumRecordBytes) {
      this.fail(
        "output_limit_exceeded",
        "A Pi RPC output record exceeds its byte limit.",
      );
    }
    if (this.#pending.byteLength < nextLength) {
      const nextCapacity = Math.min(
        this.maximumRecordBytes - 1,
        Math.max(nextLength, Math.max(1024, this.#pending.byteLength * 2)),
      );
      const next = Buffer.allocUnsafe(nextCapacity);
      this.#pending.copy(next, 0, 0, this.#pendingLength);
      this.#pending = next;
    }
    bytes.copy(this.#pending, this.#pendingLength);
    this.#pendingLength = nextLength;
  }

  private takeRecord(segment: Buffer): Buffer {
    const recordLength = this.#pendingLength + segment.byteLength;
    if (recordLength + 1 > this.maximumRecordBytes) {
      this.fail(
        "output_limit_exceeded",
        "A Pi RPC output record exceeds its byte limit.",
      );
    }
    if (this.#pendingLength === 0) return segment;
    const record = Buffer.allocUnsafe(recordLength);
    this.#pending.copy(record, 0, 0, this.#pendingLength);
    segment.copy(record, this.#pendingLength);
    this.#pendingLength = 0;
    return record;
  }

  private consume(input: Buffer, offset: number, records: unknown[]): void {
    let cursor = offset;
    input.subarray(offset).forEach((byte, relativeIndex) => {
      if (byte !== lineFeed) return;
      const newline = offset + relativeIndex;
      const segment = input.subarray(cursor, newline);
      const record = this.takeRecord(segment);
      if (records.length >= this.maximumRecordsPerChunk) {
        this.fail(
          "output_limit_exceeded",
          "A Pi RPC stdout chunk exceeds its record-count limit.",
        );
      }
      records.push(this.decode(record));
      cursor = newline + 1;
    });
    if (cursor < input.byteLength) {
      this.append(input.subarray(cursor));
    }
  }

  private decode(record: Buffer): unknown {
    if (record.byteLength === 0 || record.includes(carriageReturn)) {
      return this.fail(
        "protocol_invalid",
        "Pi RPC stdout must contain non-empty LF-only JSONL records.",
      );
    }
    let text: string;
    try {
      text = utf8.decode(record);
    } catch {
      return this.fail(
        "protocol_invalid",
        "A Pi RPC output record is not valid UTF-8.",
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return this.fail(
        "protocol_invalid",
        "A Pi RPC output record is not valid JSON.",
      );
    }
  }

  private fail(reason: PiRpcFailure["reason"], message: string): never {
    this.#failed = true;
    this.#pending = Buffer.alloc(0);
    this.#pendingLength = 0;
    throw piRpcFailure(reason, message);
  }
}
