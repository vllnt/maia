import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";

import { Effect } from "effect";

import type { TelemetryWriter } from "./layer.js";
import { makeBoundedPhysicalBatchWriter } from "./physical-batch-writer.js";
import { makePhysicalFileDropBuffer } from "./physical-file-drop-buffer.js";

const ARCHIVE_COUNT = 4;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;
const MAX_PENDING_FILE_BATCHES = 6;
const RESERVED_FINAL_FILE_BATCHES = 3;
const OPEN_APPEND_FLAGS =
  constants.O_APPEND |
  constants.O_CREAT |
  constants.O_WRONLY |
  (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);

export type RotatingFileTelemetryWriterOptions = {
  readonly archiveCount?: number;
  readonly beforePhysicalWrite?: () => Promise<void>;
  readonly maxFileBytes?: number;
};

export type RotatingFileTelemetryRuntime = {
  readonly drain: Effect.Effect<void>;
  readonly write: TelemetryWriter;
  readonly writeFinal: TelemetryWriter;
};

type WriterLimits = {
  readonly archiveCount: number;
  readonly maxFileBytes: number;
  readonly maxLineBytes: number;
};

const boundedInteger = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, Math.floor(value)));

const resolveLimits = (
  options: RotatingFileTelemetryWriterOptions,
): WriterLimits => {
  const maxFileBytes = boundedInteger(
    options.maxFileBytes ?? MAX_FILE_BYTES,
    1024,
    MAX_FILE_BYTES,
  );
  return {
    archiveCount: boundedInteger(options.archiveCount ?? ARCHIVE_COUNT, 1, 4),
    maxFileBytes,
    maxLineBytes: Math.min(MAX_LINE_BYTES, maxFileBytes - 1),
  };
};

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const renameIfPresent = async (
  source: string,
  target: string,
): Promise<void> => {
  try {
    await rename(source, target);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
};

const rotate = async (path: string, archiveCount: number): Promise<void> => {
  await rm(`${path}.${String(archiveCount)}`, { force: true });
  const indexes = Array.from(
    { length: archiveCount - 1 },
    (_, index) => archiveCount - index - 1,
  );
  await indexes.reduce(
    (previous, index) =>
      previous.then(() =>
        renameIfPresent(
          `${path}.${String(index)}`,
          `${path}.${String(index + 1)}`,
        ),
      ),
    Promise.resolve(),
  );
  await renameIfPresent(path, `${path}.1`);
};

const internalDiagnosticLine = (message: string, truncated = false): string =>
  JSON.stringify({
    component: "telemetry",
    message,
    recordType: "internal-error",
    schemaVersion: "maia.observability/v1alpha1",
    timestamp: new Date().toISOString(),
    ...(truncated ? { truncated: true } : {}),
  });

const normalizeLine = (line: string, maxLineBytes: number): string =>
  Buffer.byteLength(line) <= maxLineBytes
    ? line
    : internalDiagnosticLine(
        "Oversized observability record was discarded.",
        true,
      );

const openPrivateAppendFile = async (path: string) => {
  const handle = await open(path, OPEN_APPEND_FLAGS, 0o600);
  try {
    const metadata = await handle.stat();
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1 ||
      (typeof process.getuid === "function" &&
        metadata.uid !== process.getuid())
    ) {
      throw new TypeError("The local observability file is unsafe.");
    }
    if (process.platform !== "win32") await handle.chmod(0o600);
    return { handle, size: metadata.size };
  } catch (error) {
    await handle.close().catch(() => false);
    throw error;
  }
};

type Segment = { payload: string; readonly rotateFirst: boolean };

/** Groups the records that fit one file, so each segment is a single write. */
const planSegments = (
  lines: readonly string[],
  size: number,
  limits: WriterLimits,
): readonly Segment[] => {
  let segment: Segment = { payload: "", rotateFirst: false };
  const segments = [segment];
  let segmentEnd = size;
  lines.forEach((line) => {
    const payload = `${normalizeLine(line, limits.maxLineBytes)}\n`;
    const payloadBytes = Buffer.byteLength(payload);
    if (segmentEnd + payloadBytes > limits.maxFileBytes) {
      segment = { payload: "", rotateFirst: true };
      segments.push(segment);
      segmentEnd = 0;
    }
    segment.payload += payload;
    segmentEnd += payloadBytes;
  });
  return segments;
};

const appendLinesBounded = async (
  path: string,
  lines: readonly string[],
  limits: WriterLimits,
): Promise<void> => {
  if (lines.length === 0) return;
  let opened = await openPrivateAppendFile(path);
  try {
    await planSegments(lines, opened.size, limits).reduce(
      async (previous, segment) => {
        await previous;
        if (segment.rotateFirst) {
          await opened.handle.close();
          await rotate(path, limits.archiveCount);
          opened = await openPrivateAppendFile(path);
        }
        if (segment.payload !== "")
          await opened.handle.writeFile(segment.payload, "utf8");
      },
      Promise.resolve(),
    );
  } finally {
    await opened.handle.close().catch(() => false);
  }
};

const reportFileFailure = (): void => {
  if (!process.stderr.writableNeedDrain) {
    process.stderr.write(
      `${internalDiagnosticLine("Local observability file write failed.")}\n`,
    );
  }
};

const reportFileSaturation = (): void => {
  if (!process.stderr.writableNeedDrain) {
    process.stderr.write(
      `${internalDiagnosticLine("Local observability file queue saturated.")}\n`,
    );
  }
};

type PhysicalWriteInput = {
  readonly limits: WriterLimits;
  readonly options: RotatingFileTelemetryWriterOptions;
  readonly path: string;
  readonly physicalDrops: ReturnType<typeof makePhysicalFileDropBuffer>;
};

const makePhysicalWrite =
  (input: PhysicalWriteInput) =>
  async (lines: readonly string[]): Promise<void> => {
    await input.options.beforePhysicalWrite?.();
    await input.physicalDrops.write(lines, (batch) =>
      appendLinesBounded(input.path, batch, input.limits),
    );
  };

export const makeRotatingFileTelemetryRuntime = Effect.fn(
  "Telemetry.makeRotatingFileRuntime",
)((path: string, options: RotatingFileTelemetryWriterOptions = {}) =>
  Effect.sync(() => {
    const limits = resolveLimits(options);
    const physicalDrops = makePhysicalFileDropBuffer();
    const physicalWriter = makeBoundedPhysicalBatchWriter({
      maxPendingBatches: MAX_PENDING_FILE_BATCHES,
      onFailure: reportFileFailure,
      onRejected: physicalDrops.record,
      onSaturation: reportFileSaturation,
      reservedFinalBatches: RESERVED_FINAL_FILE_BATCHES,
      write: makePhysicalWrite({ limits, options, path, physicalDrops }),
    });
    const enqueue = (
      lines: readonly string[],
      priority: "final" | "normal",
    ) => {
      if (lines.length === 0) return Effect.void;
      return Effect.suspend(() => {
        const queued = physicalWriter.enqueue(lines, priority);
        return queued === undefined
          ? Effect.void
          : Effect.promise(() => queued);
      });
    };

    return {
      drain: Effect.promise(physicalWriter.closeAndAwaitIdle),
      write: (lines) => enqueue(lines, "normal"),
      writeFinal: (lines) => enqueue(lines, "final"),
    } satisfies RotatingFileTelemetryRuntime;
  }),
);

export const makeRotatingFileTelemetryWriter = Effect.fn(
  "Telemetry.makeRotatingFileWriter",
)(function* (path: string, options: RotatingFileTelemetryWriterOptions = {}) {
  return (yield* makeRotatingFileTelemetryRuntime(path, options)).write;
});

export const stderrTelemetryWriter: TelemetryWriter = (lines) =>
  Effect.sync(() => {
    if (!process.stderr.writableNeedDrain) {
      process.stderr.write(`${lines.join("\n")}\n`);
    }
  }).pipe(Effect.ignoreCause);
