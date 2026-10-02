import { Effect, FileSystem, Stream } from "effect";

export const maxCaptureBytes = 65_536;

// Separate lifetime budget per Node diagnostic stream. The connected container
// journey reached 67,666 bytes during shutdown; allow 256 KiB, not unlimited disk.
// This does not change the 64 KiB unary CLI response or retained-tail ceiling.
export const maxDiagnosticBytes = 262_144;

/** Unary CLI responses have a hard total-output ceiling. */
export const captureCliOutput = (
  stream: Stream.Stream<Uint8Array, unknown>,
  owner: string,
) =>
  stream.pipe(
    Stream.runFold(
      () => Buffer.alloc(0),
      (bytes, chunk) => {
        if (bytes.length + chunk.length > maxCaptureBytes)
          throw new Error(`${owner} capture exceeded budget.`);
        return Buffer.concat([bytes, chunk]);
      },
    ),
    Effect.map((bytes) => bytes.toString("utf8")),
  );

/**
 * Diagnostics are a lifetime stream, not a unary response. Spool every byte to
 * an owner-scoped disposable file: check later-issued proofs against output
 * emitted before the client learned them. Keep a bounded
 * tail in memory, including marker overlap across native chunk boundaries.
 * Read, write and observer failures propagate to the owning fiber.
 */
export const spoolDiagnostics = (
  stream: Stream.Stream<Uint8Array, unknown>,
  path: string,
  observe: (tail: Buffer) => Effect.Effect<unknown> = () => Effect.void,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.open(path, { flag: "wx", mode: 0o600 });
    let tail = Buffer.alloc(0);
    let writtenBytes = 0;
    yield* stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          if (chunk.byteLength > maxDiagnosticBytes - writtenBytes)
            return yield* Effect.die(
              new Error("Node diagnostic lifetime byte budget exceeded."),
            );
          yield* file.writeAll(chunk);
          writtenBytes += chunk.byteLength;
          // Slice before concatenation so retained memory never follows the
          // total lifetime output size (nor a large incoming native chunk).
          tail = Buffer.concat([
            tail,
            chunk.subarray(Math.max(0, chunk.length - maxCaptureBytes)),
          ]).subarray(-maxCaptureBytes);
          yield* observe(tail);
        }),
      ),
    );
    return writtenBytes;
  }).pipe(Effect.scoped);

/** Exact byte matching, including secrets split across file-read boundaries. */
export const assertDiagnosticSecretsAbsent = (
  stream: Stream.Stream<Uint8Array, unknown>,
  secrets: readonly string[],
) =>
  Effect.suspend(() => {
    const needles = secrets.map((secret) => Buffer.from(secret));
    if (needles.some((needle) => needle.length === 0))
      return Effect.die(new Error("Empty diagnostic secret check."));
    const overlap = Math.max(0, ...needles.map((needle) => needle.length - 1));
    let tail = Buffer.alloc(0);
    return stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          const bytes = Buffer.concat([tail, chunk]);
          if (needles.some((needle) => bytes.includes(needle)))
            throw new Error("Node diagnostics exposed a secret.");
          tail =
            overlap === 0
              ? Buffer.alloc(0)
              : Buffer.from(bytes.subarray(-overlap));
        }),
      ),
    );
  });
