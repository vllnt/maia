import { failProcessHostProtocol } from "./host-frame.js";
import {
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
} from "./host-protocol-contract.js";

const maximumFrameBytes =
  PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES;
const emptyBuffer: Buffer = Buffer.alloc(0);

/**
 * Incremental decoder for the hostile byte stream emitted by a native host.
 * It retains at most one bounded partial frame and rejects impossible payload
 * lengths. The lifecycle sequencer owns complete frame, nonce and order
 * validation before code observes any decoded message.
 */
export class ProcessHostFrameParser {
  #pending: Buffer = emptyBuffer;

  constructor(private readonly maximumPendingBytes: number) {
    if (
      !Number.isSafeInteger(maximumPendingBytes) ||
      maximumPendingBytes < maximumFrameBytes
    ) {
      throw failProcessHostProtocol("frame_limit");
    }
  }

  finish(): void {
    if (this.#pending.byteLength !== 0) {
      throw failProcessHostProtocol("frame_invalid");
    }
  }

  push(chunk: Uint8Array): readonly Buffer[] {
    return this.pushOwned(Buffer.from(chunk));
  }

  /** Accepts a transport-owned Buffer that the caller will not mutate. */
  pushOwned(chunk: Buffer): readonly Buffer[] {
    this.#appendOwned(chunk);
    return this.#drain();
  }

  /**
   * Drains a serialized transport chunk directly into its consumer. The exact
   * one-frame case transfers the Buffer without allocating an intermediate
   * result array; fragmented and coalesced input retains the same hard bound.
   */
  pushOwnedSerialized(chunk: Buffer, accept: (frame: Buffer) => void): void {
    if (this.#pending.byteLength === 0 && this.#isExactFrame(chunk)) {
      accept(chunk);
      return;
    }
    this.#appendOwned(chunk);
    this.#drainInto(
      Math.ceil(this.#pending.byteLength / PROCESS_HOST_FRAME_HEADER_BYTES),
      accept,
    );
  }

  #appendOwned(chunk: Buffer): void {
    if (
      chunk.byteLength === 0 ||
      chunk.byteLength > this.maximumPendingBytes ||
      this.#pending.byteLength + chunk.byteLength > this.maximumPendingBytes
    ) {
      throw failProcessHostProtocol("frame_limit");
    }
    this.#pending =
      this.#pending.byteLength === 0
        ? chunk
        : Buffer.concat(
            [this.#pending, chunk],
            this.#pending.byteLength + chunk.byteLength,
          );
  }

  #drainInto(remaining: number, accept: (frame: Buffer) => void): void {
    Array.from({ length: remaining }, () => this.#takeNext()).forEach(
      (frame) => {
        if (frame !== undefined) accept(frame);
      },
    );
  }

  #isExactFrame(chunk: Buffer): boolean {
    if (chunk.byteLength < PROCESS_HOST_FRAME_HEADER_BYTES) return false;
    const payloadBytes = chunk.readUInt32BE(12);
    if (payloadBytes > PROCESS_HOST_MAX_PAYLOAD_BYTES) {
      throw failProcessHostProtocol("frame_limit");
    }
    return chunk.byteLength === PROCESS_HOST_FRAME_HEADER_BYTES + payloadBytes;
  }

  #drain(): readonly Buffer[] {
    const maximumFrames = Math.ceil(
      this.#pending.byteLength / PROCESS_HOST_FRAME_HEADER_BYTES,
    );
    if (maximumFrames <= 128) {
      return this.#drainAvailable(maximumFrames, []);
    }
    return Array.from({ length: maximumFrames }, () => this.#takeNext()).filter(
      (frame): frame is Buffer => frame !== undefined,
    );
  }

  #drainAvailable(remaining: number, frames: Buffer[]): readonly Buffer[] {
    if (remaining === 0) return frames;
    const frame = this.#takeNext();
    if (frame === undefined) return frames;
    frames.push(frame);
    return this.#drainAvailable(remaining - 1, frames);
  }

  #takeNext(): Buffer | undefined {
    if (this.#pending.byteLength < PROCESS_HOST_FRAME_HEADER_BYTES) {
      return;
    }
    const payloadBytes = this.#pending.readUInt32BE(12);
    if (payloadBytes > PROCESS_HOST_MAX_PAYLOAD_BYTES) {
      throw failProcessHostProtocol("frame_limit");
    }
    const frameBytes = PROCESS_HOST_FRAME_HEADER_BYTES + payloadBytes;
    if (this.#pending.byteLength < frameBytes) return;
    const frame =
      this.#pending.byteLength === frameBytes
        ? this.#pending
        : Buffer.from(this.#pending.subarray(0, frameBytes));
    this.#pending =
      this.#pending.byteLength === frameBytes
        ? emptyBuffer
        : Buffer.from(this.#pending.subarray(frameBytes));
    return frame;
  }
}
