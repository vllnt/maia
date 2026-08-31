import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { installedHarnessCatalog, type InstalledHarnessId } from "./catalog.js";
import {
  parseHarnessSearchPath,
  resolveHarnessExecutable,
} from "./resolver.js";
import {
  HarnessDetectionBatchError,
  type HarnessProbeCompleted,
  type HarnessProbeOutcome,
  type HarnessProbeRequest,
  HarnessProbeRunnerError,
  HarnessVersionProbeRunner,
  type HarnessVersionProbeRunnerService,
  InstalledHarnessDetector,
} from "./service.js";

const allExecutableNames = [
  "codex",
  "cursor-agent",
  "grok",
  "vibe",
  "pi",
] as const;

const withTemporaryDirectory = <TValue, TError, TRequirements>(
  use: (directory: string) => Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-harness-detection-"))),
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

const completed = (
  output: string,
  options: Partial<
    Pick<
      HarnessProbeCompleted,
      "exitCode" | "outputTruncated" | "signal" | "standardError"
    >
  > = {},
): HarnessProbeCompleted => ({
  exitCode: options.exitCode ?? 0,
  outputTruncated: options.outputTruncated ?? false,
  ...(options.signal === undefined ? {} : { signal: options.signal }),
  standardError: options.standardError ?? new Uint8Array(),
  standardOutput: Buffer.from(output, "utf8"),
  state: "completed",
});

const runnerLayer = (run: HarnessVersionProbeRunnerService["run"]) =>
  Layer.succeed(
    HarnessVersionProbeRunner,
    HarnessVersionProbeRunner.of({ run }),
  );

const detectorLayer = (run: HarnessVersionProbeRunnerService["run"]) =>
  InstalledHarnessDetector.layerNoDeps.pipe(Layer.provide(runnerLayer(run)));

const detectWith = (
  pathValue: string,
  run: HarnessVersionProbeRunnerService["run"],
  platform: NodeJS.Platform = "darwin",
) =>
  InstalledHarnessDetector.use((detector) =>
    detector.detect({ pathValue, platform }),
  ).pipe(Effect.provide(detectorLayer(run)));

const signalTimeoutWave = (
  count: number,
  waves: readonly [
    Deferred.Deferred<true>,
    Deferred.Deferred<true>,
    Deferred.Deferred<true>,
  ],
) => {
  if (count === 2) return Deferred.succeed(waves[0], true);
  if (count === 4) return Deferred.succeed(waves[1], true);
  if (count === 5) return Deferred.succeed(waves[2], true);
  return Effect.void;
};

describe("installed harness catalog", () => {
  it("is closed, deterministic, and contains the ADE harness aliases", () => {
    expect(installedHarnessCatalog).toEqual([
      expect.objectContaining({ executableNames: ["codex"], id: "codex" }),
      expect.objectContaining({
        executableNames: ["cursor-agent"],
        id: "cursor",
      }),
      expect.objectContaining({ executableNames: ["grok"], id: "grok" }),
      expect.objectContaining({
        executableNames: ["vibe", "mistral-vibe"],
        id: "mistral-vibe",
      }),
      expect.objectContaining({ executableNames: ["pi"], id: "pi" }),
    ]);
    expect(
      installedHarnessCatalog.map((entry) => entry.versionArguments),
    ).toEqual([
      ["--version"],
      ["--version"],
      ["version", "--json"],
      ["--version"],
      ["--version"],
    ]);
  });
});

describe("installed harness executable resolution", () => {
  effectIt.effect("rejects relative, empty, and oversized search paths", () =>
    Effect.sync(() => {
      expect(parseHarnessSearchPath("relative/bin")).toEqual({
        state: "invalid",
      });
      expect(parseHarnessSearchPath(`/bin${delimiter}`)).toEqual({
        state: "invalid",
      });
      expect(parseHarnessSearchPath(`/${"x".repeat(17 * 1024)}`)).toEqual({
        state: "invalid",
      });
    }),
  );

  effectIt.effect(
    "fails closed on a non-executable PATH shadow instead of skipping it",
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
          yield* writeExecutable(join(trusted, "codex"));
          const resolution = yield* resolveHarnessExecutable(
            installedHarnessCatalog[0],
            `${shadow}${delimiter}${trusted}`,
          );
          expect(resolution).toEqual({
            executableName: "codex",
            reason: "permission_denied",
            state: "blocked",
          });
        }),
      ),
  );

  effectIt.effect(
    "resolves an executable symlink to its absolute identity",
    () =>
      withTemporaryDirectory((root) =>
        Effect.gen(function* () {
          const target = join(root, "vibe-target");
          yield* writeExecutable(target);
          yield* Effect.promise(() => symlink(target, join(root, "vibe")));
          const expectedPath = yield* Effect.promise(() => realpath(target));
          const resolution = yield* resolveHarnessExecutable(
            installedHarnessCatalog[3],
            root,
          );
          expect(resolution).toMatchObject({
            executable: {
              executableName: "vibe",
              path: expectedPath,
            },
            state: "resolved",
          });
        }),
      ),
  );

  effectIt.effect(
    "reports unsafe dangling symlinks and ignores unknown binaries",
    () =>
      withTemporaryDirectory((root) =>
        Effect.gen(function* () {
          yield* writeExecutable(join(root, "rogue-agent"));
          const unknownOnly = yield* resolveHarnessExecutable(
            installedHarnessCatalog[2],
            root,
          );
          expect(unknownOnly).toEqual({ state: "not_found" });

          yield* Effect.promise(() =>
            symlink(join(root, "missing"), join(root, "grok")),
          );
          const dangling = yield* resolveHarnessExecutable(
            installedHarnessCatalog[2],
            root,
          );
          expect(dangling).toEqual({
            executableName: "grok",
            reason: "path_unsafe",
            state: "blocked",
          });
        }),
      ),
  );
});

describe("InstalledHarnessDetector", () => {
  effectIt.effect(
    "keeps detected, available, selected, and authorized distinct",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          yield* writeExecutableCatalog(directory);
          const results = yield* InstalledHarnessDetector.use((detector) =>
            detector.detect({ pathValue: directory, platform: "darwin" }),
          ).pipe(Effect.provide(InstalledHarnessDetector.layer));
          expect(results.map((result) => result.harnessId)).toEqual([
            "codex",
            "cursor",
            "grok",
            "mistral-vibe",
            "pi",
          ]);
          expect(
            results.every(
              (result) =>
                !result.authorized &&
                !result.available &&
                result.detected &&
                result.reason === "process_authority_unavailable" &&
                !result.selected &&
                result.status === "detected",
            ),
          ).toBe(true);
        }),
      ),
  );

  effectIt.effect("returns explicit platform unsupported without probing", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const results = yield* detectWith(
        "relative-is-never-read",
        () =>
          Ref.update(calls, (count) => count + 1).pipe(
            Effect.as(completed("1.0.0")),
          ),
        "win32",
      );
      expect(results.map((result) => result.status)).toEqual([
        "unsupported",
        "unsupported",
        "unsupported",
        "unsupported",
        "unsupported",
      ]);
      expect(
        results.every(
          (result) =>
            result.status === "unsupported" &&
            result.reason === "platform_unsupported",
        ),
      ).toBe(true);
      expect(yield* Ref.get(calls)).toBe(0);
    }),
  );

  effectIt.effect(
    "reports unavailable and invalid PATH states deterministically",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          const unavailable = yield* InstalledHarnessDetector.use((detector) =>
            detector.detect({ pathValue: directory, platform: "linux" }),
          ).pipe(Effect.provide(InstalledHarnessDetector.layer));
          expect(
            unavailable.every(
              (result) =>
                result.status === "unavailable" &&
                result.reason === "executable_not_found",
            ),
          ).toBe(true);

          const invalid = yield* InstalledHarnessDetector.use((detector) =>
            detector.detect({ pathValue: "relative", platform: "linux" }),
          ).pipe(Effect.provide(InstalledHarnessDetector.layer));
          expect(
            invalid.every(
              (result) =>
                result.status === "error" && result.reason === "path_invalid",
            ),
          ).toBe(true);
        }),
      ),
  );

  effectIt.effect(
    "normalizes versions and never returns raw output or paths",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          yield* writeExecutableCatalog(directory);
          const requests: HarnessProbeRequest[] = [];
          const secret = "SECRET_AUTH_MATERIAL";
          const results = yield* detectWith(directory, (request) =>
            Effect.sync(() => {
              requests.push(request);
              return completed(`${secret} ${request.harnessId} v1.2.3\n`);
            }),
          );
          expect(
            results.every(
              (result) =>
                result.status === "available" && result.version === "1.2.3",
            ),
          ).toBe(true);
          const serialized = JSON.stringify(results);
          expect(serialized).not.toContain(directory);
          expect(serialized).not.toContain(secret);
          expect(requests).toHaveLength(5);
          expect(
            requests.every(
              (request) =>
                JSON.stringify(request.arguments_) ===
                  JSON.stringify(
                    installedHarnessCatalog.find(
                      (entry) => entry.id === request.harnessId,
                    )?.versionArguments,
                  ) &&
                Object.keys(request.environment).length ===
                  (request.harnessId === "cursor" ? 6 : 5) &&
                request.limits.maximumOutputBytes === 4 * 1024 &&
                request.limits.maximumProcessCount === 4 &&
                request.limits.maximumWallTimeMilliseconds === 2000 &&
                !request.shell &&
                request.standardInput === "ignore" &&
                request.workingDirectory === "/",
            ),
          ).toBe(true);
          expect(
            requests.every(
              (request) =>
                JSON.stringify(request.environment) ===
                JSON.stringify(
                  Object.fromEntries([
                    ["CI", "1"],
                    ["LANG", "C"],
                    ["LC_ALL", "C"],
                    ["NO_COLOR", "1"],
                    ["PATH", directory],
                    ...(request.harnessId === "cursor"
                      ? ([["NODE_COMPILE_CACHE", "/dev/null"]] as const)
                      : []),
                  ]),
                ),
            ),
          ).toBe(true);
          expect(
            requests.every((request) => request.environment.HOME === undefined),
          ).toBe(true);
        }),
      ),
  );

  effectIt.effect(
    "classifies hostile output, truncation, exits, and runner failures",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          yield* writeExecutableCatalog(directory);
          const outcomes = Object.fromEntries([
            ["codex", completed("codex 1.0.0", { exitCode: 2 })],
            ["cursor", completed("cursor 1.0.0", { exitCode: 2 })],
            ["grok", { ...completed(""), standardOutput: Uint8Array.of(255) }],
            [
              "mistral-vibe",
              completed("vibe 1.0.0", { outputTruncated: true }),
            ],
            ["pi", completed("pi 1.0.0")],
          ]) as Record<InstalledHarnessId, HarnessProbeOutcome>;
          const results = yield* detectWith(directory, (request) =>
            request.harnessId === "pi"
              ? Effect.fail(
                  new HarnessProbeRunnerError({ reason: "transport_failed" }),
                )
              : Effect.succeed(outcomes[request.harnessId]),
          );
          expect(results.map((result) => result.status)).toEqual([
            "error",
            "error",
            "error",
            "error",
            "error",
          ]);
          expect(
            results.map((result) =>
              result.status === "error" ? result.reason : result.status,
            ),
          ).toEqual([
            "probe_failed",
            "probe_failed",
            "output_invalid",
            "output_truncated",
            "probe_failed",
          ]);

          const oversized = yield* detectWith(directory, () =>
            Effect.succeed(completed(`1.0.0 ${"x".repeat(4 * 1024)}`)),
          );
          expect(
            oversized.every(
              (result) =>
                result.status === "error" &&
                result.reason === "output_truncated",
            ),
          ).toBe(true);
        }),
      ),
  );

  effectIt.effect(
    "bounds concurrency, cleans every probe, and preserves catalog order",
    () =>
      withTemporaryDirectory((directory) =>
        Effect.gen(function* () {
          yield* writeExecutableCatalog(directory);
          const active = yield* Ref.make(0);
          const maximum = yield* Ref.make(0);
          const cleaned = yield* Ref.make(0);
          const atCapacity = yield* Deferred.make<true>();
          const release = yield* Deferred.make<true>();
          const fiber = yield* detectWith(directory, (request) =>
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
                  Effect.as(completed(`${request.harnessId} 2.0.0`)),
                ),
              () =>
                Ref.update(active, (count) => count - 1).pipe(
                  Effect.andThen(Ref.update(cleaned, (count) => count + 1)),
                ),
            ),
          ).pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(atCapacity);
          expect(yield* Ref.get(maximum)).toBe(2);
          yield* Deferred.succeed(release, true);
          const results = yield* Fiber.join(fiber);
          expect(yield* Ref.get(active)).toBe(0);
          expect(yield* Ref.get(cleaned)).toBe(5);
          expect(results.map((result) => result.harnessId)).toEqual([
            "codex",
            "cursor",
            "grok",
            "mistral-vibe",
            "pi",
          ]);
        }),
      ),
  );

  effectIt.effect("times out probes and runs their interruption cleanup", () =>
    withTemporaryDirectory((directory) =>
      Effect.gen(function* () {
        yield* writeExecutableCatalog(directory);
        const started = yield* Ref.make(0);
        const cleaned = yield* Ref.make(0);
        const firstWave = yield* Deferred.make<true>();
        const secondWave = yield* Deferred.make<true>();
        const thirdWave = yield* Deferred.make<true>();
        const run = (): Effect.Effect<never> =>
          Effect.acquireUseRelease(
            Ref.updateAndGet(started, (count) => count + 1).pipe(
              Effect.tap((count) =>
                signalTimeoutWave(count, [firstWave, secondWave, thirdWave]),
              ),
            ),
            () => Effect.never,
            () => Ref.update(cleaned, (count) => count + 1),
          );
        const fiber = yield* detectWith(directory, run).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(firstWave);
        yield* TestClock.adjust("2 seconds");
        yield* Deferred.await(secondWave);
        yield* TestClock.adjust("2 seconds");
        yield* Deferred.await(thirdWave);
        yield* TestClock.adjust("2 seconds");
        const results = yield* Fiber.join(fiber);
        expect(
          results.every(
            (result) =>
              result.status === "error" && result.reason === "probe_timed_out",
          ),
        ).toBe(true);
        expect(yield* Ref.get(cleaned)).toBe(5);
      }),
    ),
  );

  effectIt.effect("fails closed when the 7s batch deadline elapses", () =>
    withTemporaryDirectory((directory) =>
      Effect.gen(function* () {
        yield* writeExecutableCatalog(directory);
        const started = yield* Ref.make(0);
        const cleaned = yield* Ref.make(0);
        const firstWave = yield* Deferred.make<true>();
        const fiber = yield* detectWith(directory, () =>
          Effect.acquireUseRelease(
            Ref.updateAndGet(started, (count) => count + 1).pipe(
              Effect.tap((count) =>
                count === 2 ? Deferred.succeed(firstWave, true) : Effect.void,
              ),
            ),
            () =>
              Effect.sleep("10 seconds").pipe(
                Effect.uninterruptible,
                Effect.as(completed("1.0.0")),
              ),
            () => Ref.update(cleaned, (count) => count + 1),
          ),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(firstWave);
        const resultFiber = yield* Effect.result(Fiber.join(fiber)).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("10 seconds");
        const result = yield* Fiber.join(resultFiber);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "HarnessDetectionBatchError",
            reason: "total_deadline",
          },
        });
        expect(
          result._tag === "Failure" ? result.failure : undefined,
        ).toBeInstanceOf(HarnessDetectionBatchError);
        expect(yield* Ref.get(cleaned)).toBe(2);
      }),
    ),
  );

  effectIt.effect("propagates cancellation while cleaning active probes", () =>
    withTemporaryDirectory((directory) =>
      Effect.gen(function* () {
        yield* writeExecutableCatalog(directory);
        const started = yield* Deferred.make<true>();
        const cleaned = yield* Ref.make(0);
        const run = (): Effect.Effect<never> =>
          Effect.acquireUseRelease(
            Deferred.succeed(started, true),
            () => Effect.never,
            () => Ref.update(cleaned, (count) => count + 1),
          );
        const fiber = yield* detectWith(directory, run).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        expect(yield* Ref.get(cleaned)).toBeGreaterThan(0);
      }),
    ),
  );
});
