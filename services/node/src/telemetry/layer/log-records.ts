import { Effect, Option, Schema } from "effect";

import type { TelemetryWriter } from "./options.js";

const LOG_RECORD_TYPES: ReadonlySet<string> = new Set([
  "internal-error",
  "log",
]);

const decodeRecordType = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ recordType: Schema.String })),
);

const isLogRecord = (line: string): boolean =>
  Option.exists(decodeRecordType(line), ({ recordType }) =>
    LOG_RECORD_TYPES.has(recordType),
  );

/**
 * Narrows a writer to log and internal-error records. Use it for a sink that
 * people or a service manager read live, such as stderr: metric snapshots and
 * spans are high volume and belong in the file.
 */
export const logRecordsOnly =
  (write: TelemetryWriter): TelemetryWriter =>
  (lines) => {
    const logs = lines.filter(isLogRecord);
    return logs.length === 0 ? Effect.void : write(logs);
  };

export const combineTelemetryWriters = (
  writers: readonly TelemetryWriter[],
): TelemetryWriter =>
  Effect.fn("Telemetry.writeAll")(function* (lines: readonly string[]) {
    yield* Effect.forEach(
      writers,
      (write) => Effect.suspend(() => write(lines)).pipe(Effect.ignoreCause),
      {
        concurrency: 4,
        discard: true,
      },
    );
  });
