import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem } from "effect";
import { describe, expect } from "vitest";

import { platformLayer } from "./release-fixture.js";
import {
  clearShipResult,
  recordShipResult,
  SAME_COMMIT_LIMIT,
  SHIP_RESULT_VARIABLE,
  shipResult,
  type ShipRun,
  writeShipResult,
} from "./ship-result.js";

/** The result `scripts/metrics/dx/dx.test.mjs` collects a report from, so the writer here and the reader there agree on one shape. */
const SHIP_RESULT_FIXTURE = fileURLToPath(
  new URL(
    "../../../../../scripts/metrics/dx/fixtures/ship-result.json",
    import.meta.url,
  ),
);

const reported = (node: string) => ({
  after: { instanceId: `instance_${node}2`, version: "0.0.0-canary.2" },
  before: { instanceId: `instance_${node}1`, version: "0.0.0-canary.1" },
  node,
});

/** The run the fixture records: the packed canary installed on 2 Nodes, 2 live Sessions kept. */
const run: ShipRun = {
  clean: true,
  commit: "a".repeat(40),
  install: {
    canary: "0.0.0-canary.2",
    limit: SAME_COMMIT_LIMIT,
    path: "packed-local-canary",
    previous: "0.0.0-canary.1",
    reported: [reported("a"), reported("b")],
  },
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
  seconds: { build: 0, update: 12.3 },
  sessions: [
    { kept: true, live: true },
    { kept: true, live: true },
  ],
};

/** A run whose second Node failed its update and lost its Session. */
const failedRun: ShipRun = {
  ...run,
  reports: [
    {
      nodes: [
        { name: "a", outcome: "updated" },
        { detail: "The install rolled back.", name: "b", outcome: "failed" },
      ],
      paused: false,
    },
  ],
  sessions: [
    { kept: true, live: true },
    { kept: false, live: true },
  ],
};

const scratch = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-ship-result-",
  });
  const path = join(directory, "result.json");
  const read = fileSystem
    .readFileString(path)
    .pipe(Effect.map((text) => JSON.parse(text) as unknown));
  return { directory, fileSystem, path, read };
});

/** Runs with `MAIA_NODE_SHIP_RESULT` naming `path`, or unset. */
const withResultFile =
  (path?: string) =>
  <TValue, TError, TContext>(effect: Effect.Effect<TValue, TError, TContext>) =>
    effect.pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: path === undefined ? {} : { [SHIP_RESULT_VARIABLE]: path },
          }),
        ),
      ),
    );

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
    "writes counts, seconds, the commit and the install path alone, in the shape `dx.mjs collect --ship-result` reads: no host name, no path and nothing a Session wrote",
    () =>
      Effect.gen(function* () {
        const { directory, fileSystem, path } = yield* scratch;
        yield* writeShipResult(path, shipResult(run));
        const text = yield* fileSystem.readFileString(path);
        const expected = yield* fileSystem.readFileString(SHIP_RESULT_FIXTURE);
        expect(JSON.parse(text)).toEqual(JSON.parse(expected));
        expect(text).not.toContain(directory);
      }).pipe(Effect.provide(platformLayer)),
  );

  it.effect(
    "writes a failed update and a dropped Session as they were counted, never as a success",
    () =>
      Effect.gen(function* () {
        const { path, read } = yield* scratch;
        yield* writeShipResult(path, shipResult(failedRun));
        expect(yield* read).toMatchObject({
          sessions: { after: 1, before: 2, dropped: 1 },
          updates: { failedOrRolledBack: 1, updated: 1 },
        });
      }).pipe(Effect.provide(platformLayer)),
  );

  it.effect(
    "records this run's result over a file an earlier run left, and gives the path it wrote",
    () =>
      Effect.gen(function* () {
        const { fileSystem, path, read } = yield* scratch;
        yield* fileSystem.writeFileString(path, '{"left":"by an earlier run"}');
        const written = yield* recordShipResult(shipResult(failedRun)).pipe(
          withResultFile(path),
        );
        expect(written).toBe(path);
        expect(yield* read).toEqual(shipResult(failedRun));
      }).pipe(Effect.provide(platformLayer)),
  );

  it.effect(
    "removes the file an earlier run left before a run, so a run without a result leaves none to read",
    () =>
      Effect.gen(function* () {
        const { fileSystem, path } = yield* scratch;
        yield* fileSystem.writeFileString(path, '{"left":"by an earlier run"}');
        yield* clearShipResult.pipe(withResultFile(path));
        expect(yield* fileSystem.exists(path)).toBe(false);
        // Clearing again finds nothing and still succeeds.
        yield* clearShipResult.pipe(withResultFile(path));
      }).pipe(Effect.provide(platformLayer)),
  );

  it.effect("writes and removes nothing when no file is named", () =>
    Effect.gen(function* () {
      const { directory, fileSystem } = yield* scratch;
      yield* clearShipResult.pipe(withResultFile());
      const written = yield* recordShipResult(shipResult(run)).pipe(
        withResultFile(),
      );
      expect(written).toBeUndefined();
      expect(yield* fileSystem.readDirectory(directory)).toEqual([]);
    }).pipe(Effect.provide(platformLayer)),
  );
});
