import { dirname, join } from "node:path";

import {
  Clock,
  DateTime,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Random,
  Schema,
} from "effect";

import { RemoteInstallError } from "../install/index.js";

const LOCK_MODE = 0o600;
const LOCK_DIRECTORY_MODE = 0o700;
const GROUP_OTHER_WRITE = 0o022;

/** Who holds the lock: the run's process ID, when it started and a token unique to that run. */
const ownerSchema = Schema.Struct({
  pid: Schema.Number.check(Schema.isInt()),
  startedAt: Schema.String,
  token: Schema.String,
});

type Owner = typeof ownerSchema.Type;

const decodeOwner = Schema.decodeUnknownOption(
  Schema.fromJsonString(ownerSchema),
);
const encodeOwner = Schema.encodeSync(Schema.fromJsonString(ownerSchema));

/**
 * The lock file of the updater whose state file is `stateFile`. It sits in a
 * directory of its own. Its protection assumes the state directory's
 * ancestors are not writable by other users.
 */
export const lockPathOf = (stateFile: string): string =>
  join(dirname(stateFile), "update-lock", "update.lock");

/**
 * The lock never goes away on its own: a run that died leaves it, and an
 * operator removes it once sure that no update run is active.
 */
const busy = (path: string, holder?: Owner) =>
  new RemoteInstallError({
    code: "busy",
    message:
      holder === undefined
        ? `The updater lock ${path} exists and names no holder. If no update run is active, remove the file.`
        : `The updater lock ${path} is held by process ${String(holder.pid)}, started ${holder.startedAt}. If that run is gone, remove the file.`,
  });

/** The holder a lock file names, when it reads and decodes. */
const holderOf = (fileSystem: FileSystem.FileSystem, path: string) =>
  fileSystem.readFileString(path).pipe(
    Effect.option,
    Effect.map((text) =>
      Option.getOrUndefined(Option.flatMap(text, decodeOwner)),
    ),
  );

const currentOwner = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const draw = yield* Random.nextInt;
  const owner: Owner = {
    pid: process.pid,
    startedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    token: `${String(process.pid)}-${Math.abs(draw).toString(16)}`,
  };
  return owner;
});

const exists = (error: { readonly reason: { readonly _tag: string } }) =>
  error.reason._tag === "AlreadyExists";

/**
 * Creates the lock file with the holder's record already inside, in one
 * atomic step: a hard link to a finished file fails when the lock exists.
 * The draft opens with the create-new flag, so a file or link already at its
 * path fails the run untouched, and cleanup removes the draft this call made.
 * Gives true when this call made the lock.
 */
const claim = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  owner: Owner,
) => {
  const draft = `${path}.${owner.token}`;
  return fileSystem
    .writeFileString(draft, encodeOwner(owner), {
      flag: "wx",
      mode: LOCK_MODE,
    })
    .pipe(
      Effect.andThen(
        fileSystem.link(draft, path).pipe(
          Effect.as(true),
          Effect.catchTag("PlatformError", (error) =>
            exists(error) ? Effect.succeed(false) : Effect.fail(error),
          ),
          Effect.ensuring(
            fileSystem.remove(draft, { force: true }).pipe(Effect.ignore),
          ),
        ),
      ),
    );
};

/** A path the updater trusts: how a failure names it, and the kind it must be. */
export type TrustedPath = {
  /** How a failure names the path, such as `The updater directory`. */
  readonly label: string;
  readonly path: string;
  readonly type: "Directory" | "File";
};

const untrusted = ({ label, path, type }: TrustedPath) =>
  new RemoteInstallError({
    code: "blocked",
    message: `${label} ${path} must be a real ${type === "Directory" ? "directory" : "file"} that you own and no one else can write; if you own it, fix it with 'chmod go-w ${path}'.`,
  });

/**
 * Fails `blocked` unless `path` is no link, has its `type`, belongs to this
 * user and the group and others cannot write it, and gives what it found. A
 * link fails before anything follows it, so a dangling link fails too.
 * A path the check cannot read fails with the platform error, for the caller
 * to name.
 */
export const requireTrustedPath = (
  trusted: TrustedPath,
): Effect.Effect<
  FileSystem.File.Info,
  PlatformError.PlatformError | RemoteInstallError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { path, type } = trusted;
    const linked = yield* fileSystem.readLink(path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (linked) return yield* Effect.fail(untrusted(trusted));
    const info = yield* fileSystem.stat(path);
    const owner = Option.getOrUndefined(info.uid);
    const mine = process.getuid === undefined || owner === process.getuid();
    if (info.type !== type || !mine || (info.mode & GROUP_OTHER_WRITE) !== 0) {
      return yield* Effect.fail(untrusted(trusted));
    }
    return info;
  });

const requireSafeDirectory = (directory: string) =>
  requireTrustedPath({
    label: "The updater directory",
    path: directory,
    type: "Directory",
  });

/**
 * Creates the lock directory private to its owner. The lock directory and the
 * state directory that holds it must pass the same check, because a user who
 * can write the state directory could rename the lock directory away. The
 * check assumes the state directory's ancestors are not writable by other
 * users.
 */
const secureDirectory = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const directory = dirname(path);
    yield* fileSystem.makeDirectory(directory, {
      mode: LOCK_DIRECTORY_MODE,
      recursive: true,
    });
    yield* requireSafeDirectory(dirname(directory));
    yield* requireSafeDirectory(directory);
    yield* fileSystem.chmod(directory, LOCK_DIRECTORY_MODE);
  });

/** Takes the lock and gives the record that names this run; a held lock is busy. */
const acquire = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* secureDirectory(fileSystem, path);
    const owner = yield* currentOwner;
    if (yield* claim(fileSystem, path, owner)) return owner;
    return yield* Effect.fail(busy(path, yield* holderOf(fileSystem, path)));
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message: `The updater lock ${path} cannot be taken.`,
        }),
      ),
    ),
  );

/** Removes the lock while it still names this run. */
const release = (path: string, owner: Owner) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const holder = yield* holderOf(fileSystem, path);
    if (holder?.token === owner.token) {
      yield* fileSystem.remove(path, { force: true });
    }
  }).pipe(Effect.ignore);

/**
 * Runs `use` while holding the updater's lock, so a manual tick and the
 * timer's tick never overlap. A second caller fails with `busy` and the
 * holder's record; nothing takes a lock over, so recovery from a dead run is
 * a manual removal of the lock file.
 */
export const withUpdateLock = <TValue, TError, TContext>(
  path: string,
  use: Effect.Effect<TValue, TError, TContext>,
): Effect.Effect<
  TValue,
  RemoteInstallError | TError,
  FileSystem.FileSystem | TContext
> =>
  Effect.acquireUseRelease(
    acquire(path),
    () => use,
    (owner) => release(path, owner),
  );
