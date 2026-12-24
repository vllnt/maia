import { Effect, Fiber, Logger, Ref, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { processResourcePolicy } from "../contract/index.js";

import { makeNativeProcessHostOutput } from "./connection/index.js";
import { NativeProcessHostState } from "./connection/index.js";
import {
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  processHostMessageType,
  type ProcessHostSnapshotPayload,
} from "./protocol/index.js";

const snapshotPayload = (index: number): ProcessHostSnapshotPayload => {
  const available = { state: "available", value: BigInt(index) } as const;
  const metrics = {
    cpuTimeMilliseconds: available,
    fileDescriptorCount: available,
    ioReadBytes: available,
    ioWriteBytes: available,
    memoryBytes: available,
    observedPeakRssBytes: available,
    processCount: available,
    rssBytes: available,
    wallTimeMilliseconds: available,
  };
  return {
    capabilityBitmap: PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
    host: metrics,
    target: metrics,
  };
};

/** Lets every fiber that can run do so, then says whether `fiber` has ended. */
const endedAfterYielding = (
  fiber: Fiber.Fiber<unknown, unknown>,
): Effect.Effect<boolean> =>
  Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
    discard: true,
  }).pipe(Effect.map(() => fiber.pollUnsafe() !== undefined));

const textOf = (chunks: readonly Uint8Array[]): readonly string[] =>
  chunks.map((chunk) => Buffer.from(chunk).toString("utf8"));

describe("native process-host bounded output", () => {
  it.each([
    ["read_denial_shared_ancestor", undefined],
    [
      "read_denial_shared_ancestor:/tmp/example-projects",
      "/tmp/example-projects",
    ],
  ])("explains how to recover from %s", async (diagnostic, folder) => {
    const log: string[] = [];
    const logger = Logger.make(({ message }) => log.push(String(message)));
    const { exit, refusal } = await Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* makeNativeProcessHostOutput(4);
        const state = yield* NativeProcessHostState.make(output, Effect.void);
        yield* state.handle(
          {
            body: {
              code: "path_invalid",
              diagnostic,
              phase: "prepare",
            },
            type: processHostMessageType.failed,
          },
          Effect.succeed(false),
        );
        const refusal = yield* Effect.flip(state.prepared);
        const exit = yield* state.exit;
        return { exit, refusal };
      }).pipe(Effect.provide(Logger.layer([logger]))),
    );
    expect(refusal.message).toContain("a shared sticky directory");
    expect(refusal.message).toContain(
      "Set XDG_RUNTIME_DIR, runtime.root, or MAIA_HOME",
    );
    expect(exit).toMatchObject({
      hostFailure: { diagnostic: refusal.message },
    });
    if (folder === undefined) {
      expect(refusal.message).not.toContain(
        "Check the Node log for the folder",
      );
    } else {
      expect(refusal.message).toContain("Check the Node log for the folder");
      expect(refusal.message).not.toContain(folder);
      expect(log.join("\n")).toContain(folder);
    }
  });

  it.each([
    ["cgroup_delegation_unavailable", true],
    ["random_unavailable", false],
  ])(
    "names a fix for %s only when a person can act on it",
    async (diagnostic, named) => {
      const refusal = await Effect.runPromise(
        Effect.gen(function* () {
          const output = yield* makeNativeProcessHostOutput(4);
          const state = yield* NativeProcessHostState.make(output, Effect.void);
          yield* state.handle(
            {
              body: { code: "path_invalid", diagnostic, phase: "prepare" },
              type: processHostMessageType.failed,
            },
            Effect.succeed(false),
          );
          return yield* Effect.flip(state.prepared);
        }),
      );
      expect(refusal.message).toContain(
        `The Maia native process host reported prepare/path_invalid: ${diagnostic}`,
      );
      const fix = [
        "Delegate=yes and DelegateSubgroup=node",
        "systemd-run --user -p Delegate=yes -p DelegateSubgroup=node",
        "loginctl enable-linger",
      ];
      fix.forEach((step) => {
        if (named) expect(refusal.message).toContain(step);
        else expect(refusal.message).not.toContain(step);
      });
    },
  );

  it("fails explicitly before bytes can exceed the combined pending budget", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* makeNativeProcessHostOutput(4);
        return yield* Effect.result(
          output.offer("stdout", Buffer.from("12345")),
        );
      }),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "saturated" },
    });
  });

  it("holds a Terminal's offer over the byte budget until the consumer takes a chunk", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeNativeProcessHostOutput(4, "wait");
          const pull = yield* Stream.toPull(output.standardOutput);
          yield* output.offer("stdout", Buffer.from("123"));
          const waiting = yield* Effect.forkChild(
            output.offer("stdout", Buffer.from("45")),
          );
          const endedWhileFull = yield* endedAfterYielding(waiting);
          const heldWhileFull = textOf(yield* pull);
          yield* Fiber.join(waiting);
          return {
            endedWhileFull,
            heldWhileFull,
            next: textOf(yield* pull),
          };
        }),
      ),
    );
    expect(result).toEqual({
      endedWhileFull: false,
      heldWhileFull: ["123"],
      next: ["45"],
    });
  });

  it("holds a Terminal's offer over the chunk budget until the consumer takes", async () => {
    const limit = processResourcePolicy.maximumPendingOutputChunks;
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeNativeProcessHostOutput(4096, "wait");
          yield* Effect.forEach(
            Array.from({ length: limit }),
            () => output.offer("stdout", Buffer.from("x")),
            { discard: true },
          );
          const waiting = yield* Effect.forkChild(
            output.offer("stdout", Buffer.from("y")),
          );
          const endedWhileFull = yield* endedAfterYielding(waiting);
          const taken = textOf(
            yield* Stream.runCollect(
              Stream.take(output.standardOutput, limit + 1),
            ),
          );
          yield* Fiber.join(waiting);
          return {
            endedWhileFull,
            last: taken.slice(-1),
            takenCount: taken.length,
          };
        }),
      ),
    );
    expect(result).toEqual({
      endedWhileFull: false,
      last: ["y"],
      takenCount: limit + 1,
    });
  });

  it("gives back nothing it did not take when a waiting offer is interrupted", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const output = yield* makeNativeProcessHostOutput(4, "wait");
          const pull = yield* Stream.toPull(output.standardOutput);
          yield* output.offer("stdout", Buffer.from("1234"));
          const waiting = yield* Effect.forkChild(
            output.offer("stdout", Buffer.from("5")),
          );
          const endedWhileFull = yield* endedAfterYielding(waiting);
          yield* Fiber.interrupt(waiting);
          const taken = textOf(yield* pull);
          const whole = yield* Effect.forkChild(
            output.offer("stdout", Buffer.from("6789")),
          );
          return {
            endedWhileFull,
            taken,
            wholeBudgetFitsAgain: yield* endedAfterYielding(whole),
          };
        }),
      ),
    );
    expect(result).toEqual({
      endedWhileFull: false,
      taken: ["1234"],
      wholeBudgetFitsAgain: true,
    });
  });

  it("fails a Terminal's chunk larger than the whole budget at once", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* makeNativeProcessHostOutput(4, "wait");
        const attempt = yield* Effect.forkChild(
          Effect.result(output.offer("stdout", Buffer.from("12345"))),
        );
        return (yield* endedAfterYielding(attempt))
          ? yield* Fiber.join(attempt)
          : "waiting";
      }),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "saturated" },
    });
  });

  it("fails another owner's offer over the budget at once", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* makeNativeProcessHostOutput(4);
        yield* output.offer("stdout", Buffer.from("123"));
        const attempt = yield* Effect.forkChild(
          Effect.result(output.offer("stdout", Buffer.from("45"))),
        );
        return (yield* endedAfterYielding(attempt))
          ? yield* Fiber.join(attempt)
          : "waiting";
      }),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "saturated" },
    });
  });

  it.each([
    ["cleanup_unknown", 0, "unknown"],
    ["cooperative_group_complete", 1, "clean"],
    ["cooperative_known_descendants_absent", 1, "clean"],
  ] as const)(
    "fences admission for %s cleanup proof",
    async (proof, expectedReleases, expectedState) => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const releases = yield* Ref.make(0);
          const output = yield* makeNativeProcessHostOutput(4);
          const state = yield* NativeProcessHostState.make(
            output,
            Ref.update(releases, (value) => value + 1),
          );
          yield* state.handle(
            { body: proof, type: processHostMessageType.cleanup },
            Effect.succeed(false),
          );
          return {
            cleanup: yield* state.cleanup,
            releases: yield* Ref.get(releases),
          };
        }),
      );
      expect(result).toMatchObject({
        cleanup: { state: expectedState },
        releases: expectedReleases,
      });
    },
  );

  it("retains the newest bounded snapshots in chronological order", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* makeNativeProcessHostOutput(4);
        const state = yield* NativeProcessHostState.make(output, Effect.void);
        const total = processResourcePolicy.maximumRawSamplesPerTree + 5;
        yield* Effect.forEach(
          Array.from({ length: total }, (_, index) => index),
          (index) =>
            state.handle(
              {
                body: snapshotPayload(index),
                type: processHostMessageType.snapshot,
              },
              Effect.succeed(false),
            ),
          { discard: true },
        );
        return {
          diagnostics: yield* state.samplingDiagnostics,
          latest: yield* state.latestSnapshot,
          recent: yield* state.recentSnapshots,
        };
      }),
    );

    expect(result.recent).toHaveLength(
      processResourcePolicy.maximumRawSamplesPerTree,
    );
    expect(
      result.recent.map(({ host }) =>
        host.cpuTimeMilliseconds.state === "available"
          ? host.cpuTimeMilliseconds.value
          : undefined,
      ),
    ).toEqual(
      Array.from(
        { length: processResourcePolicy.maximumRawSamplesPerTree },
        (_, index) => BigInt(index + 5),
      ),
    );
    expect(result.latest?.host.cpuTimeMilliseconds).toEqual({
      state: "available",
      value: BigInt(processResourcePolicy.maximumRawSamplesPerTree + 4),
    });
    expect(result.diagnostics).toMatchObject({
      retainedSampleCount: processResourcePolicy.maximumRawSamplesPerTree,
      sampleCount: processResourcePolicy.maximumRawSamplesPerTree + 5,
    });
    expect(result.diagnostics.host?.cpuTimeMilliseconds).toEqual({
      state: "available",
      value: BigInt(processResourcePolicy.maximumRawSamplesPerTree + 4),
    });
    expect(result.diagnostics.observedAtMilliseconds).toHaveLength(
      processResourcePolicy.maximumRawSamplesPerTree,
    );
    expect(
      result.diagnostics.observedAtMilliseconds.every(
        (observedAt, index, entries) =>
          index === 0 || observedAt >= (entries[index - 1] ?? 0),
      ),
    ).toBe(true);
  });
});
