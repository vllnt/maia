import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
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
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PlatformError,
} from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { faultyFileSystem } from "../testing/faulty-file-system.js";
import { withHandleMethods } from "../testing/file-handle.js";

import {
  CredentialFileFailure,
  credentialFileName,
  DirectoryDescriptors,
  MAXIMUM_CREDENTIAL_BYTES,
  openCredentialDirectory,
} from "./credential-files.js";

const NAME = credentialFileName("account_a");
const OTHER_NAME = credentialFileName("account_b");
const BYTES = Buffer.from("c2VjcmV0LW9uZQ==\n");
const REPLACEMENT = Buffer.from("cmVwbGFjZW1lbnQ=\n");
const SUFFIX = "0f8b2c64-5d1e-4a37-9c02-6b7e8d9a1c35";

let root = "";
const directory = (): string => join(root, "secret-store");

type Hook = Effect.Effect<void, PlatformError.PlatformError>;

/**
 * What runs before the real sync of a temporary file, right after a link,
 * before the removal of a temporary name and before the sync of the
 * credentials directory.
 */
const hooks: {
  directory: Effect.Effect<void, CredentialFileFailure>;
  linked: Hook;
  removal: Hook;
  temporary: (path: string) => Hook;
} = {
  directory: Effect.void,
  linked: Effect.void,
  removal: Effect.void,
  temporary: () => Effect.void,
};

const ioFailure: Hook = Effect.fail(
  PlatformError.systemError({
    _tag: "Unknown",
    description: "Input/output error",
    method: "sync",
    module: "FileSystem",
    pathOrDescriptor: "test",
  }),
);

const directoryFailure = Effect.fail(
  new CredentialFileFailure({ problem: "io" }),
);

const isTemporary = (path: string): boolean => path.endsWith(".tmp");

/** The real file system whose temporary-file syncs and temporary-name removals first run the current hook. */
const hooked = Layer.effect(
  FileSystem.FileSystem,
  FileSystem.FileSystem.use((real) =>
    Effect.succeed<FileSystem.FileSystem>({
      ...real,
      link: (from, to) =>
        real.link(from, to).pipe(Effect.tap(() => hooks.linked)),
      open: (path, options) =>
        real.open(path, options).pipe(
          Effect.map((file) =>
            isTemporary(path)
              ? withHandleMethods(file, {
                  sync: Effect.suspend(() => hooks.temporary(path)).pipe(
                    Effect.andThen(file.sync),
                  ),
                })
              : file,
          ),
        ),
      remove: (path, options) =>
        (isTemporary(path)
          ? Effect.suspend(() => hooks.removal)
          : Effect.void
        ).pipe(Effect.andThen(real.remove(path, options))),
    }),
  ),
);

/** The real directory descriptors whose sync first runs the current directory hook. */
const hookedDirectories = {
  open: (path: string) =>
    DirectoryDescriptors.defaultValue()
      .open(path)
      .pipe(
        Effect.map((held) => ({
          ...held,
          sync: Effect.suspend(() => hooks.directory).pipe(
            Effect.andThen(held.sync),
          ),
        })),
      ),
};

const platform = Layer.provideMerge(
  hooked,
  Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer),
);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-creds-"));
  hooks.directory = Effect.void;
  hooks.linked = Effect.void;
  hooks.removal = Effect.void;
  hooks.temporary = () => Effect.void;
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

type Platform = FileSystem.FileSystem | SecureRandom.SecureRandom;

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Platform>,
): Promise<TValue> =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(DirectoryDescriptors, hookedDirectories),
      Effect.provide(platform),
    ),
  );

const opened = (intent: "create" | "existing" | "read" = "create") =>
  openCredentialDirectory(directory(), intent);

const problemOf = async (
  effect: Effect.Effect<unknown, CredentialFileFailure, Platform>,
): Promise<string> => {
  const failure = await run(Effect.flip(effect));
  return failure.problem;
};

const modeOf = async (path: string): Promise<number> => {
  const { mode } = await stat(path);
  return mode & 0o777;
};

const place = async (
  name: string,
  bytes: Buffer,
  mode = 0o600,
): Promise<string> => {
  const path = join(directory(), name);
  await writeFile(path, bytes, { mode });
  await chmod(path, mode);
  return path;
};

describe("the credentials directory", () => {
  it("makes the directory private to this user and keeps one that exists", async () => {
    await run(opened());
    expect(await modeOf(directory())).toBe(0o700);
    await place(NAME, BYTES);

    const files = await run(opened());

    expect(await run(files.read(NAME))).toEqual(Option.some(BYTES));
  });

  it("never makes the directory for a profile that already started, so a vanished one stays failed", async () => {
    expect(await problemOf(opened("existing"))).toBe("missing");
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses a directory other users can enter and does not change its mode", async () => {
    await mkdir(directory(), { mode: 0o755 });
    await chmod(directory(), 0o755);

    expect(await problemOf(opened())).toBe("unsafe");
    expect(await problemOf(opened("existing"))).toBe("unsafe");
    expect(await modeOf(directory())).toBe(0o755);
  });

  it("refuses a link or a file in the directory's place", async () => {
    await mkdir(join(root, "real"), { mode: 0o700 });
    await symlink(join(root, "real"), directory());
    expect(await problemOf(opened())).toBe("unsafe");

    await rm(directory());
    await writeFile(directory(), "file", { mode: 0o600 });
    expect(await problemOf(opened())).toBe("unsafe");

    await rm(directory());
    execFileSync("mkfifo", [directory()]);
    expect(await problemOf(opened())).toBe("unsafe");
  });

  it("fails closed when the directory vanishes after the open, and never reads none", async () => {
    const files = await run(opened());
    await rm(directory(), { recursive: true });

    expect(await problemOf(files.read(NAME))).toBe("missing");
    expect(
      await problemOf(files.publish({ bytes: BYTES, fileName: NAME })),
    ).toBe("missing");
  });

  it("fails with io when the directory cannot be synced", async () => {
    hooks.directory = directoryFailure;

    expect(await problemOf(opened())).toBe("io");
  });
});

describe("publishing a credential", () => {
  it("creates one owner-private file under one name and leaves nothing else", async () => {
    const files = await run(opened());

    const outcome = await run(files.publish({ bytes: BYTES, fileName: NAME }));

    const path = join(directory(), NAME);
    expect(outcome).toBe("created");
    expect(await readFile(path)).toEqual(BYTES);
    expect(await modeOf(path)).toBe(0o600);
    const { nlink } = await stat(path);
    expect(nlink).toBe(1);
    expect(await readdir(directory())).toEqual([NAME]);
  });

  it("never replaces a file and says so", async () => {
    const files = await run(opened());
    await run(files.publish({ bytes: BYTES, fileName: NAME }));

    const outcome = await run(
      files.publish({ bytes: REPLACEMENT, fileName: NAME }),
    );

    expect(outcome).toBe("exists");
    expect(await readFile(join(directory(), NAME))).toEqual(BYTES);
    expect(await readdir(directory())).toEqual([NAME]);
  });

  it("creates exactly one of two racing publications of a name", async () => {
    const files = await run(opened());

    const outcomes = await run(
      Effect.all(
        [
          files.publish({ bytes: BYTES, fileName: NAME }),
          files.publish({ bytes: REPLACEMENT, fileName: NAME }),
        ],
        { concurrency: "unbounded" },
      ),
    );

    expect([...outcomes].sort()).toEqual(["created", "exists"]);
    expect(await readdir(directory())).toEqual([NAME]);
    const kept = await readFile(join(directory(), NAME));
    expect([BYTES, REPLACEMENT].some((bytes) => bytes.equals(kept))).toBe(true);
  });

  it("publishes nothing and leaves no temporary file when the file sync fails", async () => {
    const files = await run(opened());
    hooks.temporary = () => ioFailure;

    const problem = await problemOf(
      files.publish({ bytes: BYTES, fileName: NAME }),
    );

    expect(problem).toBe("io");
    expect(await readdir(directory())).toEqual([]);
  });

  it("does not say created when the directory sync fails, and a retry answers only after a sync succeeds", async () => {
    const files = await run(opened());
    hooks.directory = directoryFailure;

    const first = await problemOf(
      files.publish({ bytes: BYTES, fileName: NAME }),
    );
    const retry = await problemOf(
      files.publish({ bytes: REPLACEMENT, fileName: NAME }),
    );
    hooks.directory = Effect.void;
    const again = await run(
      files.publish({ bytes: REPLACEMENT, fileName: NAME }),
    );

    expect(first).toBe("io");
    expect(retry).toBe("io");
    expect(again).toBe("exists");
    expect(await readFile(join(directory(), NAME))).toEqual(BYTES);
    expect(await readdir(directory())).toEqual([NAME]);
  });

  it("holds a read and a second publication until the first leaves one name", async () => {
    const stalled = await Effect.runPromise(Deferred.make<true>());
    const release = await Effect.runPromise(Deferred.make<true>());
    hooks.removal = Deferred.succeed(stalled, true).pipe(
      Effect.andThen(Deferred.await(release)),
    );

    const settled = await run(
      Effect.gen(function* () {
        const files = yield* opened();
        const first = yield* Effect.forkChild(
          files.publish({ bytes: BYTES, fileName: NAME }),
        );
        yield* Deferred.await(stalled);
        const names = yield* Effect.promise(() =>
          stat(join(directory(), NAME)),
        );
        const read = yield* Effect.forkChild(files.read(NAME));
        const second = yield* Effect.forkChild(
          files.publish({ bytes: REPLACEMENT, fileName: NAME }),
        );
        const early = yield* Effect.timeoutOption(
          Fiber.await(read),
          "100 millis",
        );
        yield* Deferred.succeed(release, true);
        return {
          early,
          first: yield* Fiber.join(first),
          links: names.nlink,
          read: yield* Fiber.join(read),
          second: yield* Fiber.join(second),
        };
      }),
    );

    expect(settled.links).toBe(2);
    expect(Option.isNone(settled.early)).toBe(true);
    expect(settled.first).toBe("created");
    expect(settled.second).toBe("exists");
    expect(settled.read).toEqual(Option.some(BYTES));
  });

  it("fails and publishes nothing when the pathname names another directory before the link", async () => {
    const files = await run(opened());
    hooks.temporary = () =>
      Effect.promise(async () => {
        await rename(directory(), `${directory()}.moved`);
        await mkdir(directory(), { mode: 0o700 });
      });

    const problem = await problemOf(
      files.publish({ bytes: BYTES, fileName: NAME }),
    );

    expect(problem).toBe("unsafe");
    expect(await readdir(directory())).toEqual([]);
  });

  it("refuses a file swapped in under the temporary name and removes only the temporary name", async () => {
    const files = await run(opened());
    hooks.temporary = (path) =>
      Effect.promise(async () => {
        await rm(path);
        await writeFile(path, REPLACEMENT, { mode: 0o600 });
      });

    const problem = await problemOf(
      files.publish({ bytes: BYTES, fileName: NAME }),
    );

    expect(problem).toBe("unsafe");
    expect(await readdir(directory())).toEqual([NAME]);
    expect(await readFile(join(directory(), NAME))).toEqual(REPLACEMENT);
  });

  it("preserves an existing final credential when the pathname names another directory after the link", async () => {
    const files = await run(opened());
    const other = `${directory()}.other`;
    await mkdir(other, { mode: 0o700 });
    await writeFile(join(other, NAME), REPLACEMENT, { mode: 0o600 });
    hooks.linked = Effect.promise(async () => {
      await rename(directory(), `${directory()}.moved`);
      await rename(other, directory());
    });

    const problem = await problemOf(
      files.publish({ bytes: BYTES, fileName: NAME }),
    );

    expect(problem).toBe("unsafe");
    expect(await readdir(directory())).toEqual([NAME]);
    expect(await readFile(join(directory(), NAME))).toEqual(REPLACEMENT);
  });

  it("finishes the file sync an interrupt lands on and leaves no temporary file and no partial credential", async () => {
    const stalled = await Effect.runPromise(Deferred.make<true>());
    const release = await Effect.runPromise(Deferred.make<true>());
    hooks.temporary = () =>
      Deferred.succeed(stalled, true).pipe(
        Effect.andThen(Deferred.await(release)),
      );

    await run(
      Effect.gen(function* () {
        const files = yield* opened();
        const fiber = yield* Effect.forkChild(
          files.publish({ bytes: BYTES, fileName: NAME }),
        );
        yield* Deferred.await(stalled);
        const interruption = yield* Effect.forkChild(Fiber.interrupt(fiber));
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(interruption);
      }),
    );

    const entries = await readdir(directory());
    expect(entries.every((entry) => entry === NAME)).toBe(true);
    if (entries.length > 0)
      expect(await readFile(join(directory(), NAME))).toEqual(BYTES);
  });
});

describe("reading a credential", () => {
  it("reads none for a name that is not there and the bytes for one that is", async () => {
    const files = await run(opened());
    expect(await run(files.read(NAME))).toEqual(Option.none());

    await place(NAME, BYTES);

    expect(await run(files.read(NAME))).toEqual(Option.some(BYTES));
  });

  it("reads a file of exactly the largest size", async () => {
    const files = await run(opened());
    const largest = Buffer.alloc(MAXIMUM_CREDENTIAL_BYTES, "A");
    await place(NAME, largest);

    expect(await run(files.read(NAME))).toEqual(Option.some(largest));
  });

  const unsafeEntries: readonly (readonly [string, () => Promise<unknown>])[] =
    [
      [
        "a link to a private file",
        async () => {
          const target = await place(OTHER_NAME, BYTES);
          await symlink(target, join(directory(), NAME));
        },
      ],
      [
        "a FIFO",
        () => {
          execFileSync("mkfifo", [join(directory(), NAME)]);
          return Promise.resolve();
        },
      ],
      ["a directory", () => mkdir(join(directory(), NAME))],
      ["a file other users can read", () => place(NAME, BYTES, 0o644)],
      ["a file the owner cannot write", () => place(NAME, BYTES, 0o400)],
      [
        "a file with a second name",
        async () => {
          const path = await place(NAME, BYTES);
          await link(path, join(directory(), OTHER_NAME));
        },
      ],
      [
        "a file over the largest size",
        () => place(NAME, Buffer.alloc(MAXIMUM_CREDENTIAL_BYTES + 1, "A")),
      ],
    ];

  it.each(unsafeEntries)("fails closed on %s", async (_name, make) => {
    const files = await run(opened());
    await make();

    expect(await problemOf(files.read(NAME))).toBe("unsafe");
  });
});

describe("what a crash leaves behind", () => {
  const temporary = `${NAME}.${SUFFIX}.tmp`;

  it("removes a temporary file at open and restores the one name of a published credential", async () => {
    await run(opened());
    const published = await place(NAME, BYTES);
    await link(published, join(directory(), temporary));
    const { nlink } = await stat(published);
    expect(nlink).toBe(2);

    const files = await run(opened("existing"));

    expect(await readdir(directory())).toEqual([NAME]);
    expect(await run(files.read(NAME))).toEqual(Option.some(BYTES));
  });

  it("removes a half-written temporary file at open", async () => {
    await run(opened());
    await place(temporary, Buffer.from("c2Vj"));

    await run(opened());

    expect(await readdir(directory())).toEqual([]);
  });

  it("leaves every name that is not its own temporary form", async () => {
    await run(opened());
    const names = [
      "notes.txt",
      OTHER_NAME,
      `${NAME}.tmp`,
      `${NAME}.${SUFFIX}`,
      `${NAME}.${SUFFIX.toUpperCase()}.tmp`,
      `${NAME.slice(1)}.${SUFFIX}.tmp`,
    ];
    await Promise.all(names.map((name) => place(name, BYTES)));

    await run(opened("existing"));

    const remaining = await readdir(directory());
    expect(remaining.sort()).toEqual([...names].sort());
  });

  it("fails with io when the directory cannot be listed", async () => {
    await run(opened());

    const problem = await Effect.runPromise(
      Effect.flip(opened("existing")).pipe(
        Effect.provide(
          Layer.provideMerge(
            faultyFileSystem({
              method: "readDirectory",
              path: /secret-store$/u,
            }),
            Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer),
          ),
        ),
      ),
    );

    expect(problem.problem).toBe("io");
  });
});

describe("a read-only open beside a writer", () => {
  const temporary = `${NAME}.${SUFFIX}.tmp`;
  const pending = Buffer.from("cGVuZGluZw==\n");

  it("keeps a writer's temporary file and its contents, syncs nothing and refuses to publish", async () => {
    await run(opened());
    await place(NAME, BYTES);
    await place(temporary, pending);
    let syncs = 0;
    hooks.directory = Effect.sync(() => {
      syncs += 1;
    });

    const files = await run(opened("read"));
    const read = await run(files.read(NAME));
    const refused = await problemOf(
      files.publish({ bytes: REPLACEMENT, fileName: OTHER_NAME }),
    );

    expect(read).toEqual(Option.some(BYTES));
    expect(refused).toBe("unsafe");
    expect(syncs).toBe(0);
    const remaining = await readdir(directory());
    expect(remaining.toSorted()).toEqual([NAME, temporary].toSorted());
    expect(await readFile(join(directory(), temporary))).toEqual(pending);
  });

  it("never makes a missing directory and refuses one other users can enter", async () => {
    expect(await problemOf(opened("read"))).toBe("missing");
    expect(await readdir(root)).toEqual([]);
    await run(opened());
    await chmod(directory(), 0o755);

    expect(await problemOf(opened("read"))).toBe("unsafe");
    expect(await modeOf(directory())).toBe(0o755);
  });
});
