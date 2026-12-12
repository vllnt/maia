import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { join } from "node:path";

import {
  Context,
  Data,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Scope,
  Semaphore,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

/**
 * Why a credential operation failed. `missing` names a directory that
 * vanished; `unsafe` names an entry that is not a private regular file or
 * directory of this user; `io` names a failed call.
 */
export type CredentialFileProblem = "io" | "missing" | "unsafe";

export class CredentialFileFailure extends Data.TaggedError(
  "CredentialFileFailure",
)<{ readonly problem: CredentialFileProblem }> {}

const fail = (problem: CredentialFileProblem): CredentialFileFailure =>
  new CredentialFileFailure({ problem });

/** A credential of the largest secret takes about 3 KiB; a larger file is not one. */
export const MAXIMUM_CREDENTIAL_BYTES = 4096;

const CREDENTIAL_SUFFIX = ".cred";

/** The name of a publication in flight: the final name, a random suffix and `.tmp`. */
const TEMPORARY_NAME = /^[\da-f]{64}\.cred\.[\da-f-]{36}\.tmp$/u;

/** The file that holds one secret, named by a digest so no secret name reaches the disk. */
export const credentialFileName = (account: string): string =>
  `${createHash("sha256").update(account).digest("hex")}${CREDENTIAL_SUFFIX}`;

/**
 * The platform cannot cancel a write, sync or link once it submits the call.
 * An interrupt that lands during one waits for the call to settle, so a
 * descriptor never closes under a pending call.
 */
const native = <TValue, TError, TContext>(
  call: Effect.Effect<TValue, TError, TContext>,
) => Effect.uninterruptible(call);

const errorCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;

const lift = <TValue>(attempt: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: () => fail("io"), try: attempt });

const ownedByUser = (metadata: Stats): boolean =>
  typeof process.getuid !== "function" || metadata.uid === process.getuid();

const isPrivateDirectory = (metadata: Stats): boolean =>
  metadata.isDirectory() &&
  ownedByUser(metadata) &&
  (metadata.mode & 0o077) === 0;

const isPrivateFile = (metadata: Stats): boolean =>
  metadata.isFile() &&
  ownedByUser(metadata) &&
  (metadata.mode & 0o777) === 0o600 &&
  metadata.nlink === 1 &&
  metadata.size <= MAXIMUM_CREDENTIAL_BYTES;

const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

/** Creates the directory private to this user; an existing directory gets a check, not a change. */
const createDirectory = (fileSystem: FileSystem.FileSystem, path: string) =>
  fileSystem.makeDirectory(path, { mode: 0o700 }).pipe(
    Effect.catchIf(isAlreadyExists, () => Effect.void),
    Effect.mapError(() => fail("io")),
  );

/** A credential failure keeps its problem; any other failure is a failed call. */
const asFailure = (error: unknown): CredentialFileFailure =>
  error instanceof CredentialFileFailure ? error : fail("io");

/** An open directory of this user. The checks ran on the descriptor, not on a pathname. */
export type DirectoryDescriptor = {
  /** Device and inode: what the pathname must still name before a call resolves it again. */
  readonly info: { readonly dev: number; readonly ino: number };
  /** Flushes the directory entries through this descriptor, never through a pathname. */
  readonly sync: Effect.Effect<void, CredentialFileFailure>;
};

const directoryFlags =
  constants.O_RDONLY |
  constants.O_DIRECTORY |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK;

const OPEN_PROBLEMS = new Map<unknown, CredentialFileProblem>([
  ["ELOOP", "unsafe"],
  ["ENOENT", "missing"],
  ["ENOTDIR", "unsafe"],
]);

/**
 * Opens the directory itself and checks the descriptor. `O_DIRECTORY` and
 * `O_NOFOLLOW` refuse a link, a file or a FIFO in its place, and `O_NONBLOCK`
 * keeps a FIFO from blocking the open. `FileSystem.open` takes no raw flags,
 * so this lifts `node:fs`.
 */
const openDirectory = (
  path: string,
): Effect.Effect<DirectoryDescriptor, CredentialFileFailure, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      catch: (error) => fail(OPEN_PROBLEMS.get(errorCode(error)) ?? "io"),
      try: () => open(path, directoryFlags),
    }),
    (handle) => lift(() => handle.close()).pipe(Effect.ignore),
  ).pipe(
    Effect.flatMap((handle) =>
      lift(() => handle.stat()).pipe(
        Effect.filterOrFail(isPrivateDirectory, () => fail("unsafe")),
        Effect.map((info) => ({
          info,
          sync: native(lift(() => handle.sync())),
        })),
      ),
    ),
  );

/** The directory descriptors of the store; a test replaces them to fail a sync. */
export class DirectoryDescriptors extends Context.Reference<{
  readonly open: (
    path: string,
  ) => Effect.Effect<DirectoryDescriptor, CredentialFileFailure, Scope.Scope>;
}>("@maiaos/node/secret-store/DirectoryDescriptors", {
  defaultValue: () => ({ open: openDirectory }),
}) {}

/** Runs `use` with the directory open for the call and closed after it. */
const withDirectory = <TValue>(
  path: string,
  use: (
    directory: DirectoryDescriptor,
  ) => Effect.Effect<TValue, CredentialFileFailure>,
) =>
  Effect.scoped(
    Effect.service(DirectoryDescriptors).pipe(
      Effect.flatMap((descriptors) => descriptors.open(path)),
      Effect.flatMap(use),
    ),
  );

/**
 * Node has no `openat`, so every call below resolves the pathname again.
 * This check runs right before such a call and fails when the pathname no
 * longer names the open directory. A swap inside the gap that remains needs
 * this user's own access.
 */
const requireSameDirectory = (held: DirectoryDescriptor, path: string) =>
  lift(() => lstat(path)).pipe(
    Effect.filterOrFail(
      (now) => now.dev === held.info.dev && now.ino === held.info.ino,
      () => fail("unsafe"),
    ),
  );

/**
 * Removes what a crash left behind. A publication that stopped after the
 * link leaves a second name for the secret, and a read refuses a file with
 * two names. Every name of this module's temporary form goes; every other
 * name stays.
 */
const removeLeftovers = (fileSystem: FileSystem.FileSystem, path: string) =>
  fileSystem.readDirectory(path).pipe(
    Effect.flatMap((names) =>
      Effect.forEach(
        names.filter((name) => TEMPORARY_NAME.test(name)),
        (name) => fileSystem.remove(join(path, name)),
        { discard: true },
      ),
    ),
    Effect.mapError(() => fail("io")),
  );

/** `FileSystem.open` takes no raw flags, so the no-follow open lifts `node:fs`. */
const readFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * Opens the credential itself in one step, so a swap after any earlier look
 * has nothing to race: `O_NOFOLLOW` refuses a link with `ELOOP`, and
 * `O_NONBLOCK` keeps a FIFO from blocking the open. A missing file reads as
 * none; every other failure fails closed.
 */
const openCredential = (path: string) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () => open(path, readFlags),
  }).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => errorCode(error) === "ENOENT",
      () => Effect.succeedNone,
    ),
    Effect.mapError((error) =>
      fail(errorCode(error) === "ELOOP" ? "unsafe" : "io"),
    ),
  );

/** Reads the open descriptor within the bound; anything but a private regular file fails closed. */
const readOpened = (handle: FileHandle) =>
  Effect.gen(function* () {
    const info = yield* lift(() => handle.stat());
    if (!isPrivateFile(info)) return yield* Effect.fail(fail("unsafe"));
    const bytes = Buffer.alloc(MAXIMUM_CREDENTIAL_BYTES + 1);
    const { bytesRead } = yield* lift(() =>
      handle.read(bytes, 0, bytes.byteLength, 0),
    );
    if (bytesRead !== info.size) return yield* Effect.fail(fail("io"));
    return bytes.subarray(0, bytesRead);
  });

/**
 * The bytes of one credential file, or none when it does not exist. A link,
 * a FIFO, a directory, a file of another user, a file other users can open,
 * a file with a second name or a file past the bound fails closed.
 */
const readCredential = (
  directory: string,
  fileName: string,
): Effect.Effect<Option.Option<Buffer>, CredentialFileFailure> =>
  withDirectory(directory, (held) =>
    requireSameDirectory(held, directory).pipe(
      Effect.andThen(
        Effect.acquireUseRelease(
          openCredential(join(directory, fileName)),
          (opened) =>
            Option.match(opened, {
              onNone: () => Effect.succeedNone,
              onSome: (handle) => readOpened(handle).pipe(Effect.asSome),
            }),
          (opened) =>
            Option.match(opened, {
              onNone: () => Effect.void,
              onSome: (handle) =>
                lift(() => handle.close()).pipe(Effect.ignore),
            }),
        ),
      ),
    ),
  );

type Publication = {
  readonly bytes: Buffer;
  readonly directory: string;
  readonly fileName: string;
  readonly held: DirectoryDescriptor;
  readonly temporary: string;
};

/** `wx` fails on a name already taken, so the publication owns the file it creates. */
const createTemporary = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const descriptor = yield* Scope.make();
    const file = yield* fileSystem
      .open(path, { flag: "wx", mode: 0o600 })
      .pipe(Scope.provide(descriptor));
    return { descriptor, file };
  });

/** Links the written temporary file into place, which never replaces a file. */
const link = (
  fileSystem: FileSystem.FileSystem,
  { directory, fileName, temporary }: Publication,
) =>
  native(fileSystem.link(temporary, join(directory, fileName))).pipe(
    Effect.as("created" as const),
    Effect.catchIf(isAlreadyExists, () => Effect.succeed("exists" as const)),
  );

const sameFile = (own: FileSystem.File.Info, published: Stats): boolean =>
  Number(own.dev) === published.dev &&
  Option.exists(own.ino, (inode) => Number(inode) === published.ino);

/**
 * `link` takes the temporary pathname, so a file swapped in under that name
 * after the open would go live, and a directory pathname swapped after the
 * link would send this check to another directory. The name must hold the
 * inode this publication wrote. A mismatch fails the call and removes
 * nothing, because the name may hold a secret this call never created.
 */
const requireOwnFile = (file: FileSystem.File, name: string) =>
  Effect.all([file.stat, lift(() => lstat(name))]).pipe(
    Effect.filterOrFail(
      ([own, published]) => sameFile(own, published),
      () => fail("unsafe"),
    ),
    Effect.asVoid,
  );

/**
 * Links the written file, then removes the temporary name and syncs the
 * directory. Both outcomes end the same way: a retry that finds the name
 * taken may follow a link whose sync failed, so it syncs before it answers.
 * The sync comes last, so the secret is durable under one name before the
 * caller hears `created` or `exists`.
 */
const commit = (
  fileSystem: FileSystem.FileSystem,
  file: FileSystem.File,
  publication: Publication,
) =>
  Effect.gen(function* () {
    const { directory, fileName, held, temporary } = publication;
    yield* requireSameDirectory(held, directory);
    const outcome = yield* link(fileSystem, publication);
    if (outcome === "created")
      yield* requireOwnFile(file, join(directory, fileName));
    yield* native(fileSystem.remove(temporary));
    yield* held.sync;
    return outcome;
  });

/**
 * Writes the credential whole and durable under its name, or not at all, and
 * never replaces a file. The release closes the descriptor, then removes the
 * temporary file if it remains.
 */
const publish = (fileSystem: FileSystem.FileSystem, input: Publication) =>
  Effect.acquireUseRelease(
    createTemporary(fileSystem, input.temporary),
    ({ file }) =>
      native(file.writeAll(input.bytes)).pipe(
        Effect.andThen(native(file.sync)),
        Effect.andThen(commit(fileSystem, file, input)),
      ),
    ({ descriptor }, exit) =>
      Scope.close(descriptor, exit).pipe(
        Effect.andThen(fileSystem.remove(input.temporary).pipe(Effect.ignore)),
      ),
  );

type Platform = {
  readonly crypto: SecureRandom.SecureRandom["Service"];
  readonly fileSystem: FileSystem.FileSystem;
};

/**
 * Publishes one credential file. `created` and `exists` both mean the name is
 * durable in place: `created` for the file this call wrote, `exists` for a
 * file that already held the name and stays untouched, for the caller to
 * check.
 */
const publishCredential = (
  { crypto, fileSystem }: Platform,
  directory: string,
  input: { readonly bytes: Buffer; readonly fileName: string },
): Effect.Effect<"created" | "exists", CredentialFileFailure> =>
  withDirectory(directory, (held) =>
    crypto.uuidV4().pipe(
      Effect.flatMap((suffix) =>
        publish(fileSystem, {
          ...input,
          directory,
          held,
          temporary: join(directory, `${input.fileName}.${suffix}.tmp`),
        }),
      ),
      Effect.mapError(asFailure),
    ),
  );

/** The credentials of one directory. Neither call needs more than its own arguments. */
export type CredentialDirectory = {
  readonly publish: (input: {
    readonly bytes: Buffer;
    readonly fileName: string;
  }) => Effect.Effect<"created" | "exists", CredentialFileFailure>;
  readonly read: (
    fileName: string,
  ) => Effect.Effect<Option.Option<Buffer>, CredentialFileFailure>;
};

/** Checks the directory is the one opened; a writer also removes leftovers and syncs it. */
const prepareDirectory = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
  reader: boolean,
) =>
  withDirectory(directory, (held) =>
    reader
      ? requireSameDirectory(held, directory)
      : requireSameDirectory(held, directory).pipe(
          Effect.andThen(removeLeftovers(fileSystem, directory)),
          Effect.andThen(held.sync),
        ),
  );

/**
 * Makes the directory ready to hold credentials. `create` makes it with mode
 * 0700 when missing; `existing` never makes one, so a profile whose
 * directory vanished stays failed instead of starting empty. Either way the
 * directory must be a real directory of this user that no other user can
 * enter. The directory gets a sync before anything reads from it. One lock
 * serializes the publications and reads of the returned directory: between
 * the link and the removal of the temporary name a file has two names, and a
 * read in that window would refuse it. `read` checks the directory and
 * nothing more, for a process beside the writer: it removes and syncs
 * nothing and refuses to publish.
 */
export const openCredentialDirectory = (
  directory: string,
  intent: "create" | "existing" | "read",
): Effect.Effect<
  CredentialDirectory,
  CredentialFileFailure,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const crypto = yield* SecureRandom.SecureRandom;
    if (intent === "create") yield* createDirectory(fileSystem, directory);
    yield* prepareDirectory(fileSystem, directory, intent === "read");
    const lock = yield* Semaphore.make(1);
    const exclusive = lock.withPermits(1);
    return {
      publish: (input) =>
        intent === "read"
          ? Effect.fail(fail("unsafe"))
          : exclusive(
              publishCredential({ crypto, fileSystem }, directory, input),
            ),
      read: (fileName) => exclusive(readCredential(directory, fileName)),
    };
  });
