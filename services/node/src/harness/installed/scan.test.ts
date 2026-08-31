import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Logger, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type HarnessExecutableResolution,
  parseHarnessSearchPath,
  resolveHarnessExecutable,
} from "./resolver.js";
import {
  type InstalledHarnessInventoryObservation,
  type InstalledHarnessLookup,
  InstalledHarnessScanner,
  scanInstalledHarnesses,
} from "./scan.js";
import { HarnessVersionProbeRunner } from "./service.js";

const catalogIds = ["codex", "cursor", "grok", "mistral-vibe", "pi"] as const;
const allExecutableNames = [
  "codex",
  "cursor-agent",
  "grok",
  "vibe",
  "pi",
] as const;
const sensitiveEnvironmentNames = ["HOME", "LOGNAME", "USER"] as const;

const malformedSearchPaths = [
  "",
  "relative/bin",
  `/bin${delimiter}`,
  `/${"x".repeat(17 * 1024)}`,
  "/bin\0/usr",
  Array.from({ length: 65 }, (_, index) => "/".concat(String(index))).join(
    delimiter,
  ),
];

const withTemporaryDirectory = <TValue, TError, TRequirements>(
  use: (directory: string) => Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-harness-inventory-"))),
    use,
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );

const writeExecutable = (path: string) =>
  Effect.promise(async () => {
    await writeFile(path, "fixture\n", { mode: 0o700 });
    await chmod(path, 0o700);
  });

const writeExecutableCatalog = (directory: string) =>
  Effect.forEach(
    allExecutableNames,
    (name) => writeExecutable(join(directory, name)),
    { discard: true },
  );

const scanWith = (
  pathValue: string,
  options: {
    readonly lookup?: InstalledHarnessLookup;
    readonly platform?: NodeJS.Platform;
  } = {},
) =>
  scanInstalledHarnesses({
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    pathValue,
    platform: options.platform ?? "darwin",
  });

const failIfCalledLookup: InstalledHarnessLookup = () =>
  Effect.die("installed harness scan performed unexpected filesystem work");

type CapturedLog = {
  readonly fields: Record<string, unknown>;
  readonly name?: string;
  readonly serialized: string;
};

const recordFromMap = (value: Map<unknown, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    [...value].filter(
      (entry): entry is [string, unknown] => typeof entry[0] === "string",
    ),
  );

const serializeLogMessage = (message: unknown): string =>
  JSON.stringify(message, (_key, value: unknown) =>
    value instanceof Map ? recordFromMap(value) : value,
  );

const capturedLogFromMessage = (message: unknown): CapturedLog => {
  const values = Array.isArray(message) ? message : [message];
  const name = values.find((value) => typeof value === "string");
  const fields = values.find((value) => value instanceof Map);
  return {
    fields: fields instanceof Map ? recordFromMap(fields) : {},
    ...(typeof name === "string" ? { name } : {}),
    serialized: serializeLogMessage(message),
  };
};

const captureLogText = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.sync(() => [] as CapturedLog[]).pipe(
    Effect.flatMap((entries) => {
      const logger = Logger.make((options) => {
        entries.push(capturedLogFromMessage(options.message));
      });
      return effect.pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.map((value) => ({ logs: entries, value })),
      );
    }),
  );

const itemLogs = (logs: readonly CapturedLog[]) =>
  logs.filter((entry) => entry.name === "maia.node.harness.installed.item");

const batchLogs = (logs: readonly CapturedLog[]) =>
  logs.filter((entry) => entry.name === "maia.node.harness.installed.list");

const expectFiveOrdered = (
  observations: readonly InstalledHarnessInventoryObservation[],
) => {
  expect(observations.map((observation) => observation.harnessId)).toEqual([
    ...catalogIds,
  ]);
  expect(observations).toHaveLength(5);
  expect(
    observations.every(
      (observation) => !observation.authorized && !observation.selected,
    ),
  ).toBe(true);
  expect(
    observations.every(
      (observation) =>
        observation.detected === (observation.status === "detected"),
    ),
  ).toBe(true);
};

const expectAllDetected = (
  observations: readonly InstalledHarnessInventoryObservation[],
) => {
  expectFiveOrdered(observations);
  expect(
    observations.every((observation) => observation.status === "detected"),
  ).toBe(true);
};

const waitingLookup =
  (
    started: Ref.Ref<number>,
    firstWave: Deferred.Deferred<true>,
  ): InstalledHarnessLookup =>
  () =>
    Ref.updateAndGet(started, (count) => count + 1).pipe(
      Effect.tap((count) =>
        count === 2 ? Deferred.succeed(firstWave, true) : Effect.void,
      ),
      Effect.andThen(Effect.never),
    );

const sensitiveEnvironmentValues = () =>
  sensitiveEnvironmentNames
    .map((name) => process.env[name])
    .filter(
      (value): value is string => value !== undefined && value.length > 3,
    );

describe("scanInstalledHarnesses", () => {
  effectIt.effect("returns the closed catalog in exact five-item order", () =>
    withTemporaryDirectory((directory) =>
      Effect.gen(function* () {
        yield* writeExecutableCatalog(directory);
        const observations = yield* scanWith(directory);
        expectAllDetected(observations);
        expect(
          observations.map((observation) => observation.displayName),
        ).toEqual(["Codex", "Cursor", "Grok", "Mistral Vibe", "Pi"]);
      }),
    ),
  );

  effectIt.effect("never invokes the version runner or a process manager", () =>
    withTemporaryDirectory((directory) =>
      Effect.gen(function* () {
        yield* writeExecutableCatalog(directory);
        const runnerCalls = yield* Ref.make(0);
        const observations = yield* scanWith(directory).pipe(
          Effect.provide(
            Layer.succeed(
              HarnessVersionProbeRunner,
              HarnessVersionProbeRunner.of({
                run: () =>
                  Ref.update(runnerCalls, (count) => count + 1).pipe(
                    Effect.flatMap(() =>
                      Effect.die("version runner must not be called"),
                    ),
                  ),
              }),
            ),
          ),
        );
        expectAllDetected(observations);
        expect(yield* Ref.get(runnerCalls)).toBe(0);
      }),
    ),
  );

  effectIt.effect(
    "bounds filesystem lookup concurrency to two and preserves catalog order",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          yield* writeExecutableCatalog(directory);
          const active = yield* Ref.make(0);
          const maximum = yield* Ref.make(0);
          const atCapacity = yield* Deferred.make<true>();
          const release = yield* Deferred.make<true>();
          const lookup: InstalledHarnessLookup = (entry, pathValue) =>
            Effect.acquireUseRelease(
              Ref.updateAndGet(active, (count) => count + 1).pipe(
                Effect.tap((count) =>
                  Ref.update(maximum, (current) =>
                    Math.max(current, count),
                  ).pipe(
                    Effect.andThen(
                      count === 2
                        ? Deferred.succeed(atCapacity, true)
                        : Effect.void,
                    ),
                  ),
                ),
              ),
              () =>
                Deferred.await(release).pipe(
                  Effect.flatMap(() =>
                    resolveHarnessExecutable(entry, pathValue),
                  ),
                ),
              () => Ref.update(active, (count) => count - 1),
            );
          const fiber = yield* scanWith(directory, { lookup }).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(atCapacity);
          expect(yield* Ref.get(maximum)).toBe(2);
          yield* Deferred.succeed(release, true);
          const observations = yield* Fiber.join(fiber);
          expect(yield* Ref.get(active)).toBe(0);
          expectAllDetected(observations);
        }),
      ),
  );

  effectIt.effect(
    "maps the three-second whole-scan deadline with TestClock",
    () =>
      Effect.gen(function* () {
        const started = yield* Ref.make(0);
        const firstWave = yield* Deferred.make<true>();
        const captured = yield* captureLogText(
          Effect.gen(function* () {
            const fiber = yield* scanWith("/inventory", {
              lookup: waitingLookup(started, firstWave),
            }).pipe(Effect.forkChild({ startImmediately: true }));
            yield* Deferred.await(firstWave);
            yield* TestClock.adjust("3 seconds");
            return yield* Fiber.join(fiber);
          }),
        );
        expectFiveOrdered(captured.value);
        expect(
          captured.value.every(
            (observation) =>
              observation.status === "indeterminate" &&
              observation.reason === "deadline_exceeded",
          ),
        ).toBe(true);
        expect(yield* Ref.get(started)).toBe(2);
        expect(batchLogs(captured.logs)).toEqual([
          expect.objectContaining({
            fields: expect.objectContaining({
              completedLookups: 0,
              outcome: "deadline_exceeded",
              startedLookups: 2,
            }),
          }),
        ]);
        expect(
          batchLogs(captured.logs).every(
            (entry) => !("candidateLookups" in entry.fields),
          ),
        ).toBe(true);
        expect(itemLogs(captured.logs)).toHaveLength(5);
        expect(
          itemLogs(captured.logs).every(
            (entry) =>
              entry.fields.status === "indeterminate" &&
              entry.fields.reason === "deadline_exceeded",
          ),
        ).toBe(true);
      }),
  );

  effectIt.effect(
    "emits only final deadline item logs after a partial catalog completion",
    () =>
      Effect.gen(function* () {
        const hangingStarted = yield* Ref.make(0);
        const hangingWave = yield* Deferred.make<true>();
        const lookup: InstalledHarnessLookup = (entry) => {
          if (entry.id === "codex") {
            return Effect.succeed({
              executable: {
                device: "0",
                executableName: "codex",
                inode: "0",
                path: "/inventory/codex",
                sizeBytes: "1",
              },
              state: "resolved",
            });
          }
          if (entry.id === "grok") {
            return Effect.succeed({ state: "not_found" });
          }
          return Ref.updateAndGet(hangingStarted, (count) => count + 1).pipe(
            Effect.tap((count) =>
              count === 2 ? Deferred.succeed(hangingWave, true) : Effect.void,
            ),
            Effect.andThen(Effect.never),
          );
        };
        const captured = yield* captureLogText(
          Effect.gen(function* () {
            const fiber = yield* scanWith("/inventory", { lookup }).pipe(
              Effect.forkChild({ startImmediately: true }),
            );
            yield* Deferred.await(hangingWave);
            yield* TestClock.adjust("3 seconds");
            return yield* Fiber.join(fiber);
          }),
        );
        expectFiveOrdered(captured.value);
        expect(
          captured.value.every(
            (observation) =>
              observation.status === "indeterminate" &&
              observation.reason === "deadline_exceeded",
          ),
        ).toBe(true);
        expect(yield* Ref.get(hangingStarted)).toBe(2);
        expect(batchLogs(captured.logs)).toEqual([
          expect.objectContaining({
            fields: expect.objectContaining({
              completedLookups: 2,
              outcome: "deadline_exceeded",
              startedLookups: 4,
            }),
          }),
        ]);
        expect(itemLogs(captured.logs)).toHaveLength(5);
        expect(
          itemLogs(captured.logs).map((entry) => entry.fields.harnessId),
        ).toEqual([...catalogIds]);
        expect(
          itemLogs(captured.logs).every(
            (entry) =>
              entry.fields.status === "indeterminate" &&
              entry.fields.reason === "deadline_exceeded",
          ),
        ).toBe(true);
        expect(
          captured.logs.some(
            (entry) =>
              entry.fields.status === "detected" ||
              entry.fields.status === "not_detected",
          ),
        ).toBe(false);
      }),
  );

  effectIt.effect("cancellation schedules no further catalog lookups", () =>
    Effect.gen(function* () {
      const started = yield* Ref.make(0);
      const firstWave = yield* Deferred.make<true>();
      const fiber = yield* scanWith("/inventory", {
        lookup: waitingLookup(started, firstWave),
      }).pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(firstWave);
      expect(yield* Ref.get(started)).toBe(2);
      yield* Fiber.interrupt(fiber);
      expect(yield* Ref.get(started)).toBe(2);
    }),
  );

  effectIt.effect(
    "keeps one node-lifetime native-operation cap across timed-out scan waves",
    () =>
      Effect.gen(function* () {
        const atGlobalCapacity = yield* Deferred.make<true>();
        const fifthOperationStarted = yield* Deferred.make<true>();
        const noOperationsOutstanding = yield* Deferred.make<true>();
        const pending: ReturnType<
          typeof Promise.withResolvers<HarnessExecutableResolution>
        >[] = [];
        let active = 0;
        let maximumActive = 0;
        let settleImmediately = false;
        let started = 0;

        const lookup: InstalledHarnessLookup = (
          _entry,
          _pathValue,
          runNativeFilesystemOperation,
        ) =>
          runNativeFilesystemOperation(() => {
            started += 1;
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            if (started === 4) {
              Deferred.doneUnsafe(atGlobalCapacity, Effect.succeed(true));
            }
            if (started === 5) {
              Deferred.doneUnsafe(fifthOperationStarted, Effect.succeed(true));
            }
            if (settleImmediately) {
              active -= 1;
              return Promise.resolve({ state: "not_found" as const });
            }
            const operation =
              Promise.withResolvers<HarnessExecutableResolution>();
            pending.push(operation);
            return operation.promise.finally(() => {
              active -= 1;
              if (active === 0) {
                Deferred.doneUnsafe(
                  noOperationsOutstanding,
                  Effect.succeed(true),
                );
              }
            });
          }).pipe(
            Effect.map((result) =>
              result.state === "settled"
                ? result.value
                : ({ state: "not_found" } as const),
            ),
          );

        const captured = yield* captureLogText(
          InstalledHarnessScanner.use((scanner) =>
            Effect.gen(function* () {
              const first = yield* scanner
                .scan()
                .pipe(Effect.forkChild({ startImmediately: true }));
              const second = yield* scanner
                .scan()
                .pipe(Effect.forkChild({ startImmediately: true }));
              yield* Deferred.await(atGlobalCapacity);
              expect(active).toBe(4);
              expect(maximumActive).toBe(4);

              yield* TestClock.adjust("3 seconds");
              const [firstResult, secondResult] = yield* Effect.all([
                Fiber.join(first),
                Fiber.join(second),
              ]);
              [firstResult, secondResult].forEach((result) => {
                expectFiveOrdered(result);
                expect(
                  result.every(
                    (observation) =>
                      observation.status === "indeterminate" &&
                      observation.reason === "deadline_exceeded",
                  ),
                ).toBe(true);
              });

              const saturated = yield* scanner.scan();
              expectFiveOrdered(saturated);
              expect(
                saturated.every(
                  (observation) =>
                    observation.status === "indeterminate" &&
                    observation.reason === "deadline_exceeded",
                ),
              ).toBe(true);
              expect(started).toBe(4);
              expect(active).toBe(4);

              pending[0]?.resolve({ state: "not_found" });
              yield* Effect.yieldNow;
              const afterSettlement = yield* scanner
                .scan()
                .pipe(Effect.forkChild({ startImmediately: true }));
              yield* Deferred.await(fifthOperationStarted);
              expect(started).toBe(5);
              expect(active).toBe(4);
              expect(maximumActive).toBe(4);
              yield* Fiber.interrupt(afterSettlement);

              pending.forEach((operation) => {
                operation.resolve({ state: "not_found" });
              });
              yield* Deferred.await(noOperationsOutstanding);
              yield* Effect.yieldNow;

              settleImmediately = true;
              const recovered = yield* scanner.scan();
              expectFiveOrdered(recovered);
              expect(
                recovered.every(
                  (observation) => observation.status === "not_detected",
                ),
              ).toBe(true);
              expect(active).toBe(0);
              expect(maximumActive).toBe(4);
            }),
          ).pipe(
            Effect.provide(
              InstalledHarnessScanner.layer({
                lookup,
                pathValue: "/inventory",
                platform: "darwin",
              }),
            ),
          ),
        );

        expect(
          batchLogs(captured.logs).some(
            (entry) =>
              entry.fields.outcome === "saturated" &&
              entry.fields.outstandingNativeFilesystemOperations === 4 &&
              entry.fields.saturatedLookups === 5,
          ),
        ).toBe(true);
        expect(captured.logs).toContainEqual(
          expect.objectContaining({
            fields: expect.objectContaining({
              cleanupState: "settled",
              outstandingNativeFilesystemOperations: 0,
            }),
            name: "maia.node.harness.installed.native_filesystem_shutdown",
          }),
        );
      }),
  );

  effectIt.effect(
    "bounds scanner shutdown and reports non-abortable work that remains",
    () =>
      Effect.gen(function* () {
        const fourStarted = yield* Deferred.make<true>();
        let started = 0;
        const lookup: InstalledHarnessLookup = (
          _entry,
          _pathValue,
          runNativeFilesystemOperation,
        ) =>
          runNativeFilesystemOperation(() => {
            started += 1;
            if (started === 4) {
              Deferred.doneUnsafe(fourStarted, Effect.succeed(true));
            }
            return new Promise<HarnessExecutableResolution>(() => Effect.void);
          }).pipe(
            Effect.map((result) =>
              result.state === "settled"
                ? result.value
                : ({ state: "not_found" } as const),
            ),
          );

        const captured = yield* captureLogText(
          InstalledHarnessScanner.use((scanner) =>
            Effect.gen(function* () {
              const firstRequest = yield* scanner
                .scan()
                .pipe(Effect.forkChild({ startImmediately: true }));
              const secondRequest = yield* scanner
                .scan()
                .pipe(Effect.forkChild({ startImmediately: true }));
              yield* Deferred.await(fourStarted);
              yield* Effect.all(
                [Fiber.interrupt(firstRequest), Fiber.interrupt(secondRequest)],
                { discard: true },
              );
            }),
          ).pipe(
            Effect.provide(
              InstalledHarnessScanner.layer({
                lookup,
                pathValue: "/inventory",
                platform: "darwin",
              }),
            ),
          ),
        );

        expect(started).toBe(4);
        expect(captured.logs).toContainEqual(
          expect.objectContaining({
            fields: expect.objectContaining({
              cleanupState: "cleanup_unavailable",
              maximumOutstandingNativeFilesystemOperations: 4,
              outstandingNativeFilesystemOperations: 4,
              producerWaitMilliseconds: 0,
              supervisedNativeFilesystemOperationFibers: 4,
            }),
            name: "maia.node.harness.installed.native_filesystem_shutdown",
          }),
        );
      }),
  );

  effectIt.effect(
    "fails closed on malformed PATH without filesystem or process work",
    () =>
      Effect.gen(function* () {
        expect(
          malformedSearchPaths.every(
            (pathValue) =>
              parseHarnessSearchPath(pathValue).state === "invalid",
          ),
        ).toBe(true);
        yield* Effect.forEach(
          malformedSearchPaths,
          (pathValue) =>
            scanWith(pathValue, { lookup: failIfCalledLookup }).pipe(
              Effect.tap((observations) =>
                Effect.sync(() => {
                  expectFiveOrdered(observations);
                  expect(
                    observations.every(
                      (observation) =>
                        observation.status === "indeterminate" &&
                        observation.reason === "path_invalid",
                    ),
                  ).toBe(true);
                }),
              ),
            ),
          { discard: true },
        );
      }),
  );

  effectIt.effect(
    "fails closed on a hostile first PATH shadow without falling through",
    () =>
      withTemporaryDirectory((root) =>
        Effect.gen(function* () {
          const shadow = join(root, "shadow");
          const trusted = join(root, "trusted");
          yield* Effect.promise(() =>
            Promise.all([
              mkdir(shadow, { mode: 0o700 }),
              mkdir(trusted, { mode: 0o700 }),
            ]),
          );
          yield* Effect.promise(() =>
            writeFile(join(shadow, "codex"), "shadow\n", { mode: 0o600 }),
          );
          yield* writeExecutableCatalog(trusted);
          const observations = yield* scanWith(
            `${shadow}${delimiter}${trusted}`,
          );
          expectFiveOrdered(observations);
          expect(observations[0]).toMatchObject({
            detected: false,
            harnessId: "codex",
            reason: "permission_denied",
            status: "indeterminate",
          });
          expect(
            observations
              .slice(1)
              .every((observation) => observation.status === "detected"),
          ).toBe(true);
        }),
      ),
  );

  effectIt.effect(
    "returns unsupported results with zero filesystem or process work",
    () =>
      Effect.gen(function* () {
        const observations = yield* scanWith("relative-is-never-read", {
          lookup: failIfCalledLookup,
          platform: "win32",
        });
        expectFiveOrdered(observations);
        expect(
          observations.every(
            (observation) =>
              observation.status === "unsupported" &&
              observation.reason === "platform_unsupported",
          ),
        ).toBe(true);
      }),
  );

  effectIt.effect(
    "redacts paths, identities, environment, and secrets from observations and logs",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          yield* writeExecutableCatalog(directory);
          const secret = "SECRET_AUTH_MATERIAL";
          const lookup: InstalledHarnessLookup = (entry, pathValue) =>
            resolveHarnessExecutable(entry, pathValue).pipe(
              Effect.map((resolution): HarnessExecutableResolution =>
                resolution.state === "resolved"
                  ? {
                      ...resolution,
                      executable: {
                        ...resolution.executable,
                        path: `${resolution.executable.path}/${secret}`,
                      },
                    }
                  : resolution,
              ),
            );
          const captured = yield* captureLogText(
            scanWith(directory, { lookup }),
          );
          expectFiveOrdered(captured.value);
          expect(batchLogs(captured.logs)).toEqual([
            expect.objectContaining({
              fields: expect.objectContaining({
                completedLookups: 5,
                outcome: "completed",
                startedLookups: 5,
              }),
            }),
          ]);
          const serialized = `${JSON.stringify(captured.value)}\n${captured.logs
            .map((entry) => entry.serialized)
            .join("\n")}`;
          expect(serialized).not.toContain(directory);
          expect(serialized).not.toContain(secret);
          expect(serialized).not.toContain("device");
          expect(serialized).not.toContain("inode");
          expect(
            sensitiveEnvironmentValues().every(
              (value) => !serialized.includes(value),
            ),
          ).toBe(true);
        }),
      ),
  );

  effectIt.effect("scanner service freezes the startup PATH snapshot", () =>
    withTemporaryDirectory((directory) =>
      Effect.gen(function* () {
        yield* writeExecutableCatalog(directory);
        const lookups = yield* Ref.make<string[]>([]);
        const lookup: InstalledHarnessLookup = (entry, pathValue) =>
          Ref.update(lookups, (current) => [...current, pathValue]).pipe(
            Effect.flatMap(() => resolveHarnessExecutable(entry, pathValue)),
          );
        const observations = yield* InstalledHarnessScanner.use((scanner) =>
          scanner.scan(),
        ).pipe(
          Effect.provide(
            InstalledHarnessScanner.layer({
              lookup,
              pathValue: directory,
              platform: "linux",
            }),
          ),
        );
        expectAllDetected(observations);
        expect(new Set(yield* Ref.get(lookups))).toEqual(new Set([directory]));
      }),
    ),
  );
});
