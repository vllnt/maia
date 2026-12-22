import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { combineTelemetryWriters, logRecordsOnly } from "./log-records.js";
import type { TelemetryWriter } from "./options.js";

const record = (recordType: string): string => JSON.stringify({ recordType });

const recording =
  (seen: (readonly string[])[]): TelemetryWriter =>
  (lines) =>
    Effect.sync(() => {
      seen.push(lines);
    });

describe("logRecordsOnly", () => {
  it("passes log and internal-error records and drops the rest", async () => {
    const seen: (readonly string[])[] = [];
    const lines = ["log", "metric", "internal-error", "span"].map(record);
    await Effect.runPromise(logRecordsOnly(recording(seen))(lines));
    expect(seen).toEqual([[record("log"), record("internal-error")]]);
  });

  it("does not call the writer when no record is a log", async () => {
    const seen: (readonly string[])[] = [];
    await Effect.runPromise(
      logRecordsOnly(recording(seen))([record("metric"), "not json"]),
    );
    expect(seen).toEqual([]);
  });
});

describe("combineTelemetryWriters", () => {
  it("reaches every writer even when one of them fails", async () => {
    const seen: (readonly string[])[] = [];
    const failing: TelemetryWriter = () => Effect.die("sink down");
    await Effect.runPromise(
      combineTelemetryWriters([failing, recording(seen)])([record("log")]),
    );
    expect(seen).toEqual([[record("log")]]);
  });
});
