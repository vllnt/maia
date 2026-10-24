import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  Crypto,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PlatformError,
} from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { faultyFileSystem } from "../testing/faulty-file-system.js";
import { withHandleMethods } from "../testing/file-handle.js";

import {
  createSecretStoreMarker,
  readSecretStoreMarker,
  SECRET_STORE_MARKER_FILE,
  type SecretStoreMarker,
} from "./marker.js";

const MARKER: SecretStoreMarker = {
  backend: "keychain",
  keychainPath: "/Users/someone/Library/Keychains/login.keychain-db",
  storeId: "store_0123456789abcdef",
  version: 1,
};

const CREDS_MARKER: SecretStoreMarker = {
  backend: "systemd-creds",
  directory: "/home/maia/.maia/secret-store",
  storeId: "store_0123456789abcdef",
  version: 1,
};

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-marker-"));
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const markerPath = (): string => join(directory, SECRET_STORE_MARKER_FILE);

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

type Platform = Crypto.Crypto | FileSystem.FileSystem;

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Platform>,
): Promise<TValue> => Effect.runPromise(Effect.provide(effect, platform));

const refusal = (
  effect: Effect.Effect<unknown, NodeRuntimeError, Platform>,
): Promise<NodeRuntimeError> => run(Effect.flip(effect));

/** What a probe saw of the directory: each sync, and the moment one stalled. */
type Probe = {
  readonly release: Deferred.Deferred<true>;
  readonly stalled: Deferred.Deferred<true>;
  readonly synced: string[];
};

/**
 * The real file system whose directory handle notes each sync. A stalling
 * probe holds the sync until the test releases it, as on a disk that
 * answers late or never.
 */
const probed = (
  probe: Probe,
  stalls: boolean,
): Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem> =>
  Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((real) =>
      Effect.succeed<FileSystem.FileSystem>({
        ...real,
        open: (path, options) =>
          real.open(path, options).pipe(
            Effect.map((file) =>
              path === directory
                ? withHandleMethods(file, {
                    sync: Effect.suspend(() => {
                      probe.synced.push(path);
                      return stalls
                        ? Deferred.succeed(probe.stalled, true).pipe(
                            Effect.andThen(Deferred.await(probe.release)),
                            Effect.andThen(file.sync),
                          )
                        : file.sync;
                    }),
                  })
                : file,
            ),
          ),
      }),
    ),
  );

const newProbe = Effect.gen(function* () {
  return {
    release: yield* Deferred.make<true>(),
    stalled: yield* Deferred.make<true>(),
    synced: [],
  } satisfies Probe;
});

/** A start on a healthy disk syncs the marker it finds before it exposes it. */
const expectStartSyncs = async (): Promise<void> => {
  const probe = await Effect.runPromise(newProbe);

  const found = await Effect.runPromise(
    readSecretStoreMarker(directory).pipe(
      Effect.provide(Layer.provideMerge(probed(probe, false), platform)),
    ),
  );

  expect(found).toEqual(Option.some(MARKER));
  expect(probe.synced).toEqual([directory]);
};

const ONE_HOUR_MILLISECONDS = 3_600_000;

/** Runs `act` against a publication that stalls in its directory sync. */
const publishStalled = async <TValue>(
  act: (
    fiber: Fiber.Fiber<void, NodeRuntimeError>,
    release: Deferred.Deferred<true>,
  ) => Effect.Effect<TValue, unknown, TestClock.TestClock>,
): Promise<TValue> => {
  const probe = await Effect.runPromise(newProbe);
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        createSecretStoreMarker(directory, MARKER),
      );
      yield* Deferred.await(probe.stalled);
      return yield* act(fiber, probe.release);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.provideMerge(probed(probe, true), platform),
          TestClock.layer(),
        ),
      ),
    ),
  );
};

describe("secret store marker", () => {
  it("reads nothing before a marker exists", async () => {
    const found = await run(readSecretStoreMarker(directory));
    expect(Option.isNone(found)).toBe(true);
  });

  it("creates the marker owner-private and reads the same marker back", async () => {
    await run(createSecretStoreMarker(directory, MARKER));

    const found = await run(readSecretStoreMarker(directory));
    expect(found).toEqual(Option.some(MARKER));
    const metadata = await stat(markerPath());
    expect(metadata.mode & 0o777).toBe(0o600);
  });

  it("creates and reads back a systemd-creds marker the same way", async () => {
    await run(createSecretStoreMarker(directory, CREDS_MARKER));

    const found = await run(readSecretStoreMarker(directory));
    expect(found).toEqual(Option.some(CREDS_MARKER));
    const { mode } = await stat(markerPath());
    expect(mode & 0o777).toBe(0o600);
  });

  it("reads back a credentials directory of exactly 512 bytes, multibyte or not", async () => {
    const wide: SecretStoreMarker = {
      ...CREDS_MARKER,
      directory: `/${"é".repeat(255)}d`,
    };
    expect(Buffer.byteLength(wide.directory)).toBe(512);

    await run(createSecretStoreMarker(directory, wide));

    expect(await run(readSecretStoreMarker(directory))).toEqual(
      Option.some(wide),
    );
  });

  it("never replaces an existing marker", async () => {
    await run(createSecretStoreMarker(directory, MARKER));
    const before = await readFile(markerPath(), "utf8");

    const error = await refusal(
      createSecretStoreMarker(directory, { ...MARKER, storeId: "other" }),
    );

    expect(error.code).toBe("storage_failed");
    expect(await readFile(markerPath(), "utf8")).toBe(before);
  });

  it.each([
    ["text that is not JSON", "not json"],
    ["a different backend", JSON.stringify({ ...MARKER, backend: "file" })],
    ["an unknown version", JSON.stringify({ ...MARKER, version: 2 })],
    [
      "a relative keychain path",
      JSON.stringify({ ...MARKER, keychainPath: "login.keychain-db" }),
    ],
    ["an extra property", JSON.stringify({ ...MARKER, note: "x" })],
    ["a missing store identity", JSON.stringify({ ...MARKER, storeId: "" })],
    [
      "a keychain marker that names a credentials directory",
      JSON.stringify({ ...MARKER, directory: "/var/maia" }),
    ],
    [
      "a systemd-creds marker that names a keychain",
      JSON.stringify({ ...CREDS_MARKER, keychainPath: MARKER.keychainPath }),
    ],
    [
      "a relative credentials directory",
      JSON.stringify({ ...CREDS_MARKER, directory: "secret-store" }),
    ],
    [
      "an empty credentials directory",
      JSON.stringify({ ...CREDS_MARKER, directory: "" }),
    ],
    [
      "a credentials directory of 513 ASCII bytes",
      JSON.stringify({ ...CREDS_MARKER, directory: `/${"d".repeat(512)}` }),
    ],
    [
      "a credentials directory of 257 characters and 513 bytes",
      JSON.stringify({ ...CREDS_MARKER, directory: `/${"é".repeat(256)}` }),
    ],
    [
      "a systemd-creds marker of an unknown version",
      JSON.stringify({ ...CREDS_MARKER, version: 2 }),
    ],
    [
      "a systemd-creds marker without a directory",
      JSON.stringify({
        backend: CREDS_MARKER.backend,
        storeId: CREDS_MARKER.storeId,
        version: 1,
      }),
    ],
    [
      "more bytes than a marker holds",
      `${JSON.stringify(MARKER)}${" ".repeat(4096)}`,
    ],
  ])("fails closed on %s", async (_name, content) => {
    await writeFile(markerPath(), content, { mode: 0o600 });

    const error = await refusal(readSecretStoreMarker(directory));

    expect(error.code).toBe("storage_corrupt");
    expect(error.message).not.toContain("not json");
  });

  describe("an entry that is not a plain marker file", () => {
    it("fails closed on a link to nothing instead of reading no marker", async () => {
      await symlink(join(directory, "gone.json"), markerPath());

      const error = await refusal(readSecretStoreMarker(directory));

      expect(error.code).toBe("storage_corrupt");
    });

    it("fails closed on a link to a valid marker", async () => {
      await writeFile(
        join(directory, "elsewhere.json"),
        JSON.stringify(MARKER),
        {
          mode: 0o600,
        },
      );
      await symlink(join(directory, "elsewhere.json"), markerPath());

      const error = await refusal(readSecretStoreMarker(directory));

      expect(error.code).toBe("storage_corrupt");
    });

    it("fails closed on a directory in the marker's place", async () => {
      await mkdir(markerPath());

      const error = await refusal(readSecretStoreMarker(directory));

      expect(error.code).toBe("storage_corrupt");
    });

    it("fails closed on a FIFO instead of blocking on it", async () => {
      execFileSync("mkfifo", [markerPath()]);

      const error = await refusal(readSecretStoreMarker(directory));

      expect(error.code).toBe("storage_corrupt");
    });

    it("fails closed when the state directory is not a directory", async () => {
      await writeFile(join(directory, "plain"), "", { mode: 0o600 });

      const error = await refusal(
        readSecretStoreMarker(join(directory, "plain")),
      );

      expect(error.code).toBe("storage_failed");
    });

    it("reads the marker with one open and no separate inspection a swap could race", async () => {
      await run(createSecretStoreMarker(directory, MARKER));

      const found = await Effect.runPromise(
        readSecretStoreMarker(directory).pipe(
          Effect.provide(
            Layer.provideMerge(
              faultyFileSystem({
                method: "readLink",
                path: /secret-store\.json$/u,
              }),
              platform,
            ),
          ),
        ),
      );

      expect(found).toEqual(Option.some(MARKER));
    });
  });

  describe("durability", () => {
    it("syncs the directory when it finds a marker, so a restart settles a link a crash left unsynced", async () => {
      await run(createSecretStoreMarker(directory, MARKER));

      await expectStartSyncs();
    });

    it("fails closed when the directory cannot be synced", async () => {
      await run(createSecretStoreMarker(directory, MARKER));

      const error = await Effect.runPromise(
        Effect.flip(readSecretStoreMarker(directory)).pipe(
          Effect.provide(
            Layer.provideMerge(
              faultyFileSystem({ method: "sync", path: /maia-marker-[^/]*$/u }),
              platform,
            ),
          ),
        ),
      );

      expect(error.code).toBe("storage_failed");
    });

    it("finishes the directory sync an interrupt lands on, then stops and leaves the marker for the next start to sync", async () => {
      await publishStalled((fiber, release) =>
        Effect.gen(function* () {
          const interrupting = yield* Effect.forkChild(Fiber.interrupt(fiber));
          yield* Deferred.succeed(release, true);
          yield* Fiber.join(interrupting);
        }),
      );

      expect(await readdir(directory)).toEqual([SECRET_STORE_MARKER_FILE]);
      await expectStartSyncs();
    });

    it("waits for a directory sync that answers late and then publishes", async () => {
      await publishStalled((fiber, release) =>
        TestClock.adjust(ONE_HOUR_MILLISECONDS).pipe(
          Effect.andThen(Deferred.succeed(release, true)),
          Effect.andThen(Fiber.join(fiber)),
        ),
      );

      expect(await readdir(directory)).toEqual([SECRET_STORE_MARKER_FILE]);
    });
  });

  describe("a native call the platform already submitted", () => {
    const SETTLING_TURNS = 50;
    const removalFailure = PlatformError.systemError({
      _tag: "PermissionDenied",
      description: "The removal is refused.",
      method: "remove",
      module: "FileSystem",
    });
    const inertFile: FileSystem.File = {
      [FileSystem.FileTypeId]: FileSystem.FileTypeId,
      read: () => Effect.succeed(0),
      readAlloc: () => Effect.succeedNone,
      seek: () => Effect.succeed(BigInt(0)),
      stat: Effect.die("This test reads no metadata."),
      sync: Effect.void,
      truncate: () => Effect.void,
      write: () => Effect.succeed(0),
      writeAll: () => Effect.void,
    };

    /**
     * A file system with no disk. The call named `held` waits on a fiber that
     * an interrupt cannot cancel and that finishes when the gate opens, as a
     * submitted `fs` call does; an unmasked caller still abandons its wait on
     * an interrupt.
     */
    const submittedCalls = (
      held: string,
      events: string[],
      gate: { open: Deferred.Deferred<true>; reached: Deferred.Deferred<true> },
    ) => {
      const call = (name: string) =>
        name === held
          ? Effect.gen(function* () {
              const native = yield* Effect.forkDetach(
                Deferred.await(gate.open).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      events.push(`${name} settled`);
                    }),
                  ),
                ),
              );
              yield* Deferred.succeed(gate.reached, true);
              return yield* Fiber.join(native);
            })
          : Effect.void;
      return FileSystem.makeNoop({
        link: () => call("link"),
        open: (path) =>
          Effect.succeed(
            withHandleMethods(inertFile, {
              sync: call(path === directory ? "directory sync" : "file sync"),
              writeAll: () => call("write"),
            }),
          ),
        remove: () =>
          Effect.sync(() => {
            events.push("removal failed");
          }).pipe(Effect.andThen(Effect.fail(removalFailure))),
      });
    };

    it.each(["write", "file sync", "link", "directory sync"])(
      "keeps the publication, and so the profile lock, until the %s settles, though an interrupt lands and the cleanup fails",
      async (held) => {
        const events: string[] = [];
        const gate = await Effect.runPromise(
          Effect.all({
            open: Deferred.make<true>(),
            reached: Deferred.make<true>(),
          }),
        );
        const holdingLock = createSecretStoreMarker(directory, MARKER).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              events.push("lock released");
            }),
          ),
        );

        const whilePending = await Effect.runPromise(
          Effect.gen(function* () {
            const publication = yield* Effect.forkChild(holdingLock);
            yield* Deferred.await(gate.reached);
            const interrupting = yield* Effect.forkChild(
              Fiber.interrupt(publication),
            );
            yield* Effect.forEach(
              Array.from({ length: SETTLING_TURNS }),
              () => Effect.yieldNow,
              { discard: true },
            );
            const seen = [...events];
            yield* Deferred.succeed(gate.open, true);
            yield* Fiber.join(interrupting);
            return seen;
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(
                  FileSystem.FileSystem,
                  submittedCalls(held, events, gate),
                ),
                NodeCrypto.layer,
              ),
            ),
          ),
        );

        expect(whilePending).toEqual([]);
        expect(events).toEqual([
          `${held} settled`,
          "removal failed",
          "lock released",
        ]);
      },
    );
  });

  describe("the temporary file the publication creates", () => {
    it("closes its descriptor before it removes the file", async () => {
      const events: string[] = [];
      const ordered = Layer.effect(
        FileSystem.FileSystem,
        FileSystem.FileSystem.use((real) =>
          Effect.succeed<FileSystem.FileSystem>({
            ...real,
            open: (path, options) =>
              path.endsWith(".tmp")
                ? Effect.addFinalizer(() =>
                    Effect.sync(() => {
                      events.push("closed");
                    }),
                  ).pipe(Effect.andThen(real.open(path, options)))
                : real.open(path, options),
            remove: (path, options) =>
              Effect.sync(() => {
                events.push("removed");
              }).pipe(Effect.andThen(real.remove(path, options))),
          }),
        ),
      );

      await Effect.runPromise(
        createSecretStoreMarker(directory, MARKER).pipe(
          Effect.provide(Layer.provideMerge(ordered, platform)),
        ),
      );

      expect(events).toEqual(["closed", "removed"]);
    });
  });

  describe("a temporary file the publication does not own", () => {
    it("survives a publication that finds its name taken", async () => {
      const fixedCrypto = Layer.succeed(
        Crypto.Crypto,
        Crypto.make({
          digest: () => Effect.die("This test hashes nothing."),
          randomBytes: (size) => new Uint8Array(size).fill(171),
        }),
      );
      const suffix = await Effect.runPromise(
        Crypto.Crypto.use((crypto) => crypto.randomUUIDv4).pipe(
          Effect.provide(fixedCrypto),
        ),
      );
      const taken = join(
        directory,
        `${SECRET_STORE_MARKER_FILE}.${suffix}.tmp`,
      );
      await writeFile(taken, "kept", { mode: 0o600 });

      const error = await Effect.runPromise(
        Effect.flip(createSecretStoreMarker(directory, MARKER)).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, fixedCrypto)),
        ),
      );

      expect(error.code).toBe("storage_failed");
      expect(await readFile(taken, "utf8")).toBe("kept");
      expect(await readdir(directory)).toEqual([
        `${SECRET_STORE_MARKER_FILE}.${suffix}.tmp`,
      ]);
    });
  });
});
