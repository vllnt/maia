import { createHash } from "node:crypto";

import { it as effectIt } from "@effect/vitest";
import { ByteSize, Effect, Fiber, FileSystem, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeExecutableVersionReader } from "./executable-version.js";

const constant = (version: string) =>
  `...,VERSION:"${version}",FEEDBACK_CHANNEL:"x"`;

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const BINARY = Buffer.from(`xx${constant("2.1.304")}yy`, "latin1");

const SHA = digest(BINARY);

const info = (ino: number): FileSystem.File.Info => ({
  atime: Option.none(),
  birthtime: Option.none(),
  blksize: Option.none(),
  blocks: Option.none(),
  dev: 1n,
  gid: Option.none(),
  ino: Option.some(BigInt(ino)),
  mode: 0o500,
  mtime: Option.none(),
  nlink: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(10),
  type: "File",
  uid: Option.none(),
});

/** A file served by `stream`, whose inode is `ino()`; `opened` counts the streams opened. */
const served = (input: {
  readonly ino?: () => number;
  readonly opened: { count: number };
  readonly stream: () => Stream.Stream<Uint8Array>;
}) =>
  FileSystem.makeNoop({
    stat: () => Effect.succeed(info(input.ino?.() ?? 1)),
    stream: () => {
      input.opened.count += 1;
      return input.stream();
    },
  });

const reader = (files: FileSystem.FileSystem, deadline?: "10 millis") =>
  makeExecutableVersionReader(files, deadline);

const approved = { path: "/state/claude", sha256: SHA };

describe("Claude executable version", () => {
  it("reads the compiled-in version, also across a chunk boundary", async () => {
    const bytes = BINARY;
    const opened = { count: 0 };
    const program = Effect.flatMap(
      reader(
        served({
          opened,
          stream: () => Stream.make(bytes.subarray(0, 14), bytes.subarray(14)),
        }),
      ),
      (read) => read(approved),
    );
    await expect(Effect.runPromise(program)).resolves.toEqual(
      Option.some("2.1.304"),
    );
  });

  it("gives none when the format is not recognized, and remembers that", async () => {
    const opened = { count: 0 };
    const plain = Buffer.from("no version");
    const own = { ...approved, sha256: digest(plain) };
    const program = Effect.gen(function* () {
      const read = yield* reader(
        served({ opened, stream: () => Stream.make(plain) }),
      );
      yield* read(own);
      return yield* read(own);
    });
    await expect(Effect.runPromise(program)).resolves.toEqual(Option.none());
    expect(opened.count).toBe(1);
  });

  it("gives none for bytes that do not hash to the approved digest, and does not remember it", async () => {
    const opened = { count: 0 };
    const program = Effect.gen(function* () {
      const read = yield* reader(
        served({ opened, stream: () => Stream.make(BINARY) }),
      );
      const other = { ...approved, sha256: "b".repeat(64) };
      yield* read(other);
      return yield* read(other);
    });
    await expect(Effect.runPromise(program)).resolves.toEqual(Option.none());
    expect(opened.count).toBe(2);
  });

  it("gives none for a file it cannot read or stat, and reads again next time", async () => {
    const opened = { count: 0 };
    const program = Effect.gen(function* () {
      const read = yield* reader(
        served({
          opened,
          stream: () => Stream.fail(new Error("denied") as never),
        }),
      );
      yield* read(approved);
      return yield* read(approved);
    });
    await expect(Effect.runPromise(program)).resolves.toEqual(Option.none());
    expect(opened.count).toBe(2);
    const unstatable = await Effect.runPromise(
      Effect.flatMap(reader(FileSystem.makeNoop({})), (read) => read(approved)),
    );
    expect(unstatable).toEqual(Option.none());
  });

  it("gives none past the deadline", async () => {
    const opened = { count: 0 };
    const program = Effect.flatMap(
      reader(served({ opened, stream: () => Stream.never }), "10 millis"),
      (read) => read(approved),
    );
    await expect(Effect.runPromise(program)).resolves.toEqual(Option.none());
  });

  it("gives none within the deadline when the stat stalls", async () => {
    const stalled = FileSystem.makeNoop({ stat: () => Effect.never });
    const program = Effect.flatMap(reader(stalled, "10 millis"), (read) =>
      read(approved),
    );
    await expect(Effect.runPromise(program)).resolves.toEqual(Option.none());
  });

  it("shares one failure with launches that waited, then tries again for a later launch", async () => {
    const opened = { count: 0 };
    const failing = () =>
      Stream.fromEffect(
        Effect.sleep("5 millis").pipe(
          Effect.andThen(Effect.fail(new Error("denied") as never)),
        ),
      );
    const program = Effect.gen(function* () {
      const read = yield* reader(served({ opened, stream: failing }));
      const together = yield* Effect.all(
        [read(approved), read(approved), read(approved)],
        {
          concurrency: "unbounded",
        },
      );
      const sharedReads = opened.count;
      yield* read(approved);
      return { later: opened.count, sharedReads, together };
    });
    const result = await Effect.runPromise(program);
    expect(result.together).toEqual([
      Option.none(),
      Option.none(),
      Option.none(),
    ]);
    expect(result.sharedReads).toBe(1);
    expect(result.later).toBe(2);
  });

  it("streams a binary once, even for launches that start together", async () => {
    const opened = { count: 0 };
    const bytes = BINARY;
    const program = Effect.flatMap(
      reader(served({ opened, stream: () => Stream.make(bytes) })),
      (read) =>
        Effect.all([read(approved), read(approved), read(approved)], {
          concurrency: "unbounded",
        }),
    );
    await expect(Effect.runPromise(program)).resolves.toEqual([
      Option.some("2.1.304"),
      Option.some("2.1.304"),
      Option.some("2.1.304"),
    ]);
    expect(opened.count).toBe(1);
  });

  it("reads again for a new digest or when another file takes the path", async () => {
    const opened = { count: 0 };
    let ino = 1;
    const bytes = BINARY;
    const program = Effect.gen(function* () {
      const read = yield* reader(
        served({ ino: () => ino, opened, stream: () => Stream.make(bytes) }),
      );
      yield* read(approved);
      yield* read({ ...approved, sha256: "b".repeat(64) });
      ino = 2;
      yield* read(approved);
    });
    await Effect.runPromise(program);
    expect(opened.count).toBe(3);
  });
});

const read = (
  opened: { count: number },
  stream: () => Stream.Stream<Uint8Array>,
) => reader(served({ opened, stream }), "10 seconds" as never);

effectIt.effect(
  "gives staggered waiters the one outcome of a lookup that times out",
  () =>
    Effect.gen(function* () {
      const opened = { count: 0 };
      const lookup = yield* read(opened, () => Stream.never);
      const first = yield* Effect.forkChild(lookup(approved));
      yield* TestClock.adjust("6 seconds");
      const second = yield* Effect.forkChild(lookup(approved));
      yield* TestClock.adjust("3 seconds");
      const third = yield* Effect.forkChild(lookup(approved));
      yield* TestClock.adjust("1 second");
      const answers = yield* Effect.all([
        Fiber.join(first),
        Fiber.join(second),
        Fiber.join(third),
      ]);
      expect(answers).toEqual([Option.none(), Option.none(), Option.none()]);
      expect(opened.count).toBe(1);
    }),
);

describe("Claude executable version under a test clock", () => {
  effectIt.effect(
    "publishes the outcome when the lookup in flight is cancelled",
    () =>
      Effect.gen(function* () {
        const opened = { count: 0 };
        const lookup = yield* read(opened, () =>
          opened.count === 1 ? Stream.never : Stream.make(BINARY),
        );
        const leader = yield* Effect.forkChild(lookup(approved));
        yield* TestClock.adjust("1 second");
        const waiter = yield* Effect.forkChild(lookup(approved));
        yield* TestClock.adjust("1 second");
        yield* Fiber.interrupt(leader);
        expect(yield* Fiber.join(waiter)).toEqual(Option.none());
        expect(opened.count).toBe(1);
        expect(yield* lookup(approved)).toEqual(Option.some("2.1.304"));
        expect(opened.count).toBe(2);
      }),
  );
});
