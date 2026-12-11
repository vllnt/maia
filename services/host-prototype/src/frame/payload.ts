import { FrameError, type FrameFailure, nonceBytes } from "./frame.js";

/**
 * The payloads this prototype reads and writes. A LAUNCH payload, in order:
 * target u16, tier u16, CPU ms u64, memory bytes u64, process count u32, wall
 * ms u64, standard input u16, invocation attachment u16, executable and working
 * directory (u32 length + UTF-8), arguments (u16 count of u32 strings),
 * environment (u16 count of u16 key and u32 value) and three u32 stream
 * limits. Tier 4, a person's terminal, appends a terminal block; the prototype
 * refuses it.
 */
export type Launch = {
  readonly arguments_: readonly string[];
  readonly environment: readonly (readonly [string, string])[];
  readonly executable: string;
  readonly target: number;
  readonly tier: number;
  readonly workingDirectory: string;
};

const terminalTier = 4;
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const invalid = (): FrameError => new FrameError({ reason: "messageInvalid" });

class PayloadReader {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  finish(): void {
    if (this.offset !== this.bytes.byteLength) throw invalid();
  }

  /** A non-zero limit, which every launch limit must be. */
  limit(read: () => number): void {
    if (read() === 0) throw invalid();
  }

  text(length: number): string {
    const start = this.take(length);
    return decoder.decode(this.bytes.subarray(start, start + length));
  }

  u16(): number {
    return this.view.getUint16(this.take(2));
  }

  u32(): number {
    return this.view.getUint32(this.take(4));
  }

  /** The prototype reads values up to 2^53, above any limit. */
  u64(): number {
    const high = this.u32();
    const low = this.u32();
    if (high >= 0x20_00_00) throw invalid();
    return high * 0x1_00_00_00_00 + low;
  }

  private take(length: number): number {
    const start = this.offset;
    if (start + length > this.bytes.byteLength) throw invalid();
    this.offset = start + length;
    return start;
  }
}

const readList = <TItem>(
  reader: PayloadReader,
  read: () => TItem,
): readonly TItem[] => Array.from({ length: reader.u16() }, read);

const readPreamble = (reader: PayloadReader) => {
  const target = reader.u16();
  const tier = reader.u16();
  if (tier === terminalTier)
    throw new FrameError({ reason: "platformUnsupported" });
  reader.limit(() => reader.u64());
  reader.limit(() => reader.u64());
  reader.limit(() => reader.u32());
  reader.limit(() => reader.u64());
  if (reader.u16() > 1 || reader.u16() > 1) throw invalid();
  return { target, tier };
};

/** Throws a FrameError on a payload this prototype cannot read. */
export const decodeLaunch = (payload: Uint8Array): Launch => {
  const reader = new PayloadReader(payload);
  const { target, tier } = readPreamble(reader);
  const executable = reader.text(reader.u32());
  const workingDirectory = reader.text(reader.u32());
  const arguments_ = readList(reader, () => reader.text(reader.u32()));
  const environment = readList(
    reader,
    () => [reader.text(reader.u16()), reader.text(reader.u32())] as const,
  );
  reader.limit(() => reader.u32());
  reader.limit(() => reader.u32());
  reader.limit(() => reader.u32());
  reader.finish();
  return {
    arguments_,
    environment,
    executable,
    target,
    tier,
    workingDirectory,
  };
};

const bytesOf = (size: number, write: (view: DataView) => void): Uint8Array => {
  const bytes = new Uint8Array(size);
  write(new DataView(bytes.buffer));
  return bytes;
};

/** PREPARED: target u16, tier u16, capability bitmap u64, 32-byte receipt. */
export const encodePrepared = (
  launch: Launch,
  receipt: Uint8Array,
): Uint8Array => {
  const bytes = bytesOf(12 + nonceBytes, (view) => {
    view.setUint16(0, launch.target);
    view.setUint16(2, launch.tier);
  });
  bytes.set(receipt, 12);
  return bytes;
};

/** STARTED: nanoseconds u64, then 0: no terminal. */
export const encodeStarted = (nanoseconds: bigint): Uint8Array =>
  bytesOf(10, (view) => {
    view.setUint32(0, Number(nanoseconds / 0x1_00_00_00_00n));
    view.setUint32(4, Number(nanoseconds % 0x1_00_00_00_00n));
  });

/** EXIT: has-code u16 (1), signal u16 (0: none), code u32. */
export const encodeExit = (code: number): Uint8Array =>
  bytesOf(8, (view) => {
    view.setUint16(0, 1);
    view.setUint32(4, code);
  });

const failurePhase = { launch: 2, protocol: 4, run: 5 } as const;
const failureCode: Readonly<Record<"internal" | FrameFailure, number>> = {
  frameInvalid: 5,
  internal: 1,
  messageInvalid: 5,
  platformUnsupported: 4,
};

/** FAILED: phase u16, code u16, diagnostic (u16 length + UTF-8). */
export const encodeFailed = (
  phase: keyof typeof failurePhase,
  code: "internal" | FrameFailure,
  diagnostic: string,
): Uint8Array => {
  const text = encoder.encode(diagnostic.slice(0, 256));
  const bytes = bytesOf(6 + text.byteLength, (view) => {
    view.setUint16(0, failurePhase[phase]);
    view.setUint16(2, failureCode[code]);
    view.setUint16(4, text.byteLength);
  });
  bytes.set(text, 6);
  return bytes;
};

/** The domain the PREPARED receipt hashes before the nonce and launch payload. */
export const preparedReceiptDomain = encoder.encode(
  "maia.process-host/v3/prepared\0",
);
