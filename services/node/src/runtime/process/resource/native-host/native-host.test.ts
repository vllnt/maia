import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Fiber, Logger, Ref, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { processResourcePolicy } from "../contract/index.js";

import {
  type NativeProcessHostArtifactExpectation,
  openNativeProcessHostArtifact,
} from "./artifact/index.js";
import { makeNativeProcessHostOutput } from "./connection/index.js";
import { NativeProcessHostState } from "./connection/index.js";
import {
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  PROCESS_HOST_PROTOCOL_VERSION,
  ProcessHostFrameParser,
  processHostMessageType,
  type ProcessHostSnapshotPayload,
} from "./protocol/index.js";

const roots: string[] = [];
const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 90);
const maximumFrameBytes =
  PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES;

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

const temporaryRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-native-host-"));
  roots.push(root);
  return root;
};

const artifactFixture = async (): Promise<{
  readonly expectation: NativeProcessHostArtifactExpectation;
  readonly path: string;
  readonly root: string;
}> => {
  const root = await temporaryRoot();
  const path = join(root, "maia-process-host-darwin-arm64");
  const content = Buffer.from("qualified native host fixture\n", "utf8");
  await writeFile(path, content, { mode: 0o700 });
  await chmod(path, 0o700);
  return {
    expectation: {
      basename: "maia-process-host-darwin-arm64",
      nodeExecutablePath: join(root, "maia-node"),
      protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
      sha256: createHash("sha256").update(content).digest("hex"),
      targetTriple: "darwin-arm64",
    },
    path,
    root,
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

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("native process-host hostile stream parser", () => {
  it("reassembles split frames and drains many coalesced frames without recursion", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    const frame = encodeProcessHostMessage(nonce, {
      type: processHostMessageType.start,
    });
    expect(parser.push(frame.subarray(0, 7))).toEqual([]);
    expect(parser.push(frame.subarray(7))).toEqual([frame]);
    const coalesced = Buffer.concat(Array.from({ length: 4000 }, () => frame));
    expect(parser.push(coalesced)).toHaveLength(4000);
    expect(() => {
      parser.finish();
    }).not.toThrow();
  });

  it("copies public fragments but transfers an explicitly transport-owned frame", () => {
    const frame = encodeProcessHostMessage(nonce, {
      type: processHostMessageType.start,
    });
    const fragmented = new ProcessHostFrameParser(maximumFrameBytes);
    const first = Buffer.from(frame.subarray(0, 7));
    fragmented.push(first);
    first.fill(0);
    expect(fragmented.push(frame.subarray(7))).toEqual([frame]);

    const owned = new ProcessHostFrameParser(maximumFrameBytes);
    expect(owned.pushOwned(frame)[0]).toBe(frame);

    const serialized = new ProcessHostFrameParser(maximumFrameBytes);
    const accepted: Buffer[] = [];
    serialized.pushOwnedSerialized(frame, (acceptedFrame) => {
      accepted.push(acceptedFrame);
    });
    expect(accepted).toEqual([frame]);
    expect(accepted[0]).toBe(frame);
  });

  it("rejects oversized declarations and truncated EOF", () => {
    const oversized = Buffer.alloc(PROCESS_HOST_FRAME_HEADER_BYTES);
    oversized.writeUInt32BE(PROCESS_HOST_MAX_PAYLOAD_BYTES + 1, 12);
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    expect(() => parser.push(oversized)).toThrow(
      expect.objectContaining({ reason: "frame_limit" }),
    );
    const truncated = new ProcessHostFrameParser(maximumFrameBytes);
    truncated.push(Buffer.alloc(12));
    expect(() => {
      truncated.finish();
    }).toThrow(expect.objectContaining({ reason: "frame_invalid" }));
  });
});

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

describe("native process-host artifact qualification", () => {
  it("holds a digest-checked no-follow descriptor for the exact sibling", async () => {
    const fixture = await artifactFixture();
    const lease = await Effect.runPromise(
      Effect.scoped(openNativeProcessHostArtifact(fixture.expectation)),
    );
    expect(lease).toMatchObject({
      path: fixture.path,
      targetTriple: "darwin-arm64",
    });
    expect(lease.descriptor).toBeGreaterThan(0);
  });

  it("fails closed for digest drift and symlink substitution", async () => {
    const fixture = await artifactFixture();
    const wrongDigest = {
      ...fixture.expectation,
      sha256: "00".repeat(32),
    };
    await expect(
      Effect.runPromise(
        Effect.scoped(openNativeProcessHostArtifact(wrongDigest)),
      ),
    ).rejects.toMatchObject({ code: "path_invalid" });
    const link = join(fixture.root, "linked-host");
    await symlink(fixture.path, link);
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openNativeProcessHostArtifact({
            ...fixture.expectation,
            basename: "linked-host",
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "path_invalid" });
  });
});
