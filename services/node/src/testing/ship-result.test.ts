import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { platformLayer } from "./release-fixture.js";
import { shipResult, type ShipRun, writeShipResult } from "./ship-result.js";

/** The result `scripts/metrics/dx/dx.test.mjs` collects a report from, so the writer here and the reader there agree on one shape. */
const SHIP_RESULT_FIXTURE = new URL(
  "../../../../scripts/metrics/dx/fixtures/ship-result.json",
  import.meta.url,
);

/** The run the fixture records: 2 Nodes updated, 2 live Sessions kept. */
const run: ShipRun = {
  clean: true,
  commit: "a".repeat(40),
  nodes: 2,
  recordedAt: "2026-11-18T12:00:00.000Z",
  reports: [
    {
      nodes: [
        { name: "a", outcome: "updated" },
        { name: "b", outcome: "updated" },
      ],
      paused: false,
    },
  ],
  seconds: { build: 4.5, update: 12.3 },
  sessions: [
    { kept: true, live: true },
    { kept: true, live: true },
  ],
};

describe("ship result", () => {
  it("counts a Session live before the update that the update did not keep as dropped", () => {
    const sessions = [
      { kept: true, live: true },
      { kept: false, live: true },
      { kept: false, live: false },
    ];
    expect(shipResult({ ...run, sessions }).sessions).toEqual({
      after: 1,
      before: 2,
      dropped: 1,
    });
  });

  it.effect(
    "writes counts, seconds and the commit alone, in the shape `dx.mjs collect --ship-result` reads: no host name, no path and nothing a Session wrote",
    () =>
      Effect.gen(function* () {
        const directory = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "maia-ship-result-"))),
          (path) =>
            Effect.promise(() => rm(path, { force: true, recursive: true })),
        );
        const path = join(directory, "result.json");
        yield* writeShipResult(path, shipResult(run)).pipe(
          Effect.provide(platformLayer),
        );
        const text = yield* Effect.promise(() => readFile(path, "utf8"));
        const expected = yield* Effect.promise(() =>
          readFile(SHIP_RESULT_FIXTURE, "utf8"),
        );
        expect(JSON.parse(text)).toEqual(JSON.parse(expected));
        expect(text).not.toContain(directory);
      }),
  );
});
