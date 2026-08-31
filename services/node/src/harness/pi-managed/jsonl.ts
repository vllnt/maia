import {
  MANAGED_PI_WORKER_MAX_OUTPUT_BYTES,
  type ManagedPiWorkerEvent,
  ManagedPiWorkerProtocolError,
  parseManagedPiWorkerEvent,
} from "@maiaos/agent-harness/managed-worker/protocol";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";

const CARRIAGE_RETURN = 13;
const LINE_FEED = 10;
export const MANAGED_PI_MAX_EVENTS_PER_CHUNK = 256;
const utf8 = new TextDecoder("utf-8", { fatal: true });

const protocolFailure = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("frame_invalid", message);
const limitFailure = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "frame_too_large",
    "A managed Pi worker event exceeds its byte limit.",
  );

const decodeRecord = (record: Buffer): ManagedPiWorkerEvent => {
  if (record.byteLength === 0 || record.includes(CARRIAGE_RETURN)) {
    throw protocolFailure(
      "Managed Pi worker stdout requires non-empty LF-only records.",
    );
  }
  let text: string;
  try {
    text = utf8.decode(record);
  } catch {
    throw protocolFailure("A managed Pi worker event is not valid UTF-8.");
  }
  try {
    return parseManagedPiWorkerEvent(text);
  } catch (error) {
    throw protocolFailure(
      error instanceof ManagedPiWorkerProtocolError
        ? error.message
        : "The managed Pi worker event is invalid.",
    );
  }
};

/** Strict bounded LF framing for arbitrary managed-process stdout chunks. */
export class ManagedPiWorkerEventDecoder {
  #failed = false;
  #pending = Buffer.alloc(0);

  accept(chunk: Uint8Array): readonly ManagedPiWorkerEvent[] {
    if (this.#failed) return [];
    try {
      return this.#accept(Buffer.from(chunk));
    } catch (error) {
      this.#failed = true;
      this.#pending = Buffer.alloc(0);
      throw error;
    }
  }

  finish(): void {
    if (this.#failed || this.#pending.byteLength === 0) return;
    this.#failed = true;
    this.#pending = Buffer.alloc(0);
    throw protocolFailure(
      "Managed Pi worker stdout ended with an unterminated record.",
    );
  }

  #accept(chunk: Buffer): readonly ManagedPiWorkerEvent[] {
    const records: ManagedPiWorkerEvent[] = [];
    let cursor = 0;
    chunk.forEach((byte, index) => {
      if (byte !== LINE_FEED) return;
      if (records.length >= MANAGED_PI_MAX_EVENTS_PER_CHUNK) {
        throw limitFailure();
      }
      const segment = chunk.subarray(cursor, index);
      const record = Buffer.concat([this.#pending, segment]);
      this.#pending = Buffer.alloc(0);
      if (record.byteLength + 1 > MANAGED_PI_WORKER_MAX_OUTPUT_BYTES) {
        throw limitFailure();
      }
      records.push(decodeRecord(record));
      cursor = index + 1;
    });
    if (cursor < chunk.byteLength) {
      this.#pending = Buffer.concat([this.#pending, chunk.subarray(cursor)]);
      if (this.#pending.byteLength + 1 > MANAGED_PI_WORKER_MAX_OUTPUT_BYTES) {
        throw limitFailure();
      }
    }
    return records;
  }
}
