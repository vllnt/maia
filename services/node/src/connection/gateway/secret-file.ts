import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  type Stats,
} from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Connection } from "@maiaos/protocol";
import {
  Clock,
  Config,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Redacted,
  Schedule,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretRef,
  type SecretStoreService,
} from "../../secret-store/index.js";

/**
 * Custody of a gateway API key: one owner-private file in the Connection's
 * Maia-managed root, under the rules the Node applies to `auth.json` (a
 * regular file, mode 0600, one hard link, no symbolic link). The key is
 * written once and never logged, journaled or returned; callers hold it as
 * `Redacted` until it reaches a worker's environment or an HTTP header, the
 * two places it may go.
 */
export const GATEWAY_KEY_FILE_NAME = "gateway-key";
/** A GitHub App's private key, kept as base64url PKCS#8 under the same rules. */
export const GITHUB_APP_KEY_FILE_NAME = "github-app-key";
/** A Routine trigger's signing secret, kept under the same rules in the trigger's own root. */
export const TRIGGER_SECRET_FILE_NAME = "signing-secret";
type KeyFileName =
  | typeof GATEWAY_KEY_FILE_NAME
  | typeof GITHUB_APP_KEY_FILE_NAME
  | typeof TRIGGER_SECRET_FILE_NAME;
/** The name of each key file in a refusal, what it serves, and how its owner recovers. */
const KEY_FILES = {
  [GATEWAY_KEY_FILE_NAME]: {
    label: "gateway API key",
    owner: "connection",
    recovery:
      "disable it with 'maia connection disable' and run 'maia login gateway' with a new name",
    retry: "run the same command again to finish",
  },
  [GITHUB_APP_KEY_FILE_NAME]: {
    label: "GitHub App private key",
    owner: "connection",
    recovery:
      "revoke it with 'maia connection github revoke' and create a new Connection",
    retry: "run the same command again to finish",
  },
  [TRIGGER_SECRET_FILE_NAME]: {
    label: "trigger signing secret",
    owner: "trigger",
    recovery:
      "disable the trigger with 'maia routine trigger disable' and add a new one",
    retry:
      "fix the storage, then replay the original confirmation with the same command ID, proof and input digest",
  },
} as const satisfies Record<
  KeyFileName,
  {
    readonly label: string;
    readonly owner: "connection" | "trigger";
    readonly recovery: string;
    readonly retry: string;
  }
>;
/** The key files a Connection's root holds. */
const isConnectionKeyName = (name: string): name is KeyFileName =>
  name === GATEWAY_KEY_FILE_NAME || name === GITHUB_APP_KEY_FILE_NAME;
const MAXIMUM_KEY_FILE_BYTES = 8 * 1024;
const MAXIMUM_KEY_BYTES = 4096;
const keyPattern = /^[!-~]{8,4096}$/u;
const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
const createFlags =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
/**
 * `O_NOFOLLOW` refuses a link in the key's place and `O_NONBLOCK` keeps a FIFO
 * swapped in after the path check from blocking the open.
 */
const readFlags =
  constants.O_RDONLY |
  noFollow |
  (process.platform === "win32" ? 0 : constants.O_NONBLOCK);
const utf8 = new TextDecoder("utf-8", { fatal: true });

const unsafeKey = (name: KeyFileName) => (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The ${KEY_FILES[name].label} is missing or unsafe, so this ${KEY_FILES[name].owner} fails closed: ${KEY_FILES[name].recovery}.`,
  );
const storeFailure = (name: KeyFileName) => (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    `The ${KEY_FILES[name].label} could not be stored; ${KEY_FILES[name].retry}.`,
  );

const ownedByUser = (metadata: Stats): boolean =>
  typeof process.getuid !== "function" || metadata.uid === process.getuid();

const isPrivateDirectory = (metadata: Stats): boolean =>
  metadata.isDirectory() &&
  !metadata.isSymbolicLink() &&
  ownedByUser(metadata) &&
  (process.platform === "win32" || (metadata.mode & 0o077) === 0);

const isPrivateKeyFile = (metadata: Stats): boolean =>
  metadata.isFile() &&
  !metadata.isSymbolicLink() &&
  metadata.nlink === 1 &&
  ownedByUser(metadata) &&
  metadata.size <= MAXIMUM_KEY_FILE_BYTES &&
  (process.platform === "win32" || (metadata.mode & 0o777) === 0o600);

const sameFile = (left: Stats, right: Stats): boolean =>
  left.dev === right.dev && left.ino === right.ino;

const requirePrivateRoot = (root: string, failure: () => NodeRuntimeError) =>
  Effect.tryPromise({ catch: failure, try: () => lstat(root) }).pipe(
    Effect.filterOrFail(isPrivateDirectory, failure),
  );

const closeHandle = (name: KeyFileName, handle: FileHandle) =>
  Effect.tryPromise({
    catch: storeFailure(name),
    try: () => handle.close(),
  }).pipe(Effect.ignore);

const promised = <TValue>(name: KeyFileName, try_: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: storeFailure(name), try: try_ });

const writeKey = (
  name: KeyFileName,
  handle: FileHandle,
  key: Redacted.Redacted,
) =>
  promised(name, () =>
    handle.writeFile(`${Redacted.value(key)}\n`, "utf8"),
  ).pipe(
    Effect.andThen(promised(name, () => handle.chmod(0o600))),
    Effect.andThen(promised(name, () => handle.sync())),
  );

/**
 * Fills the buffer from the start of the file until end of file or the
 * buffer is full. The buffer is one byte over the bound, so a file that grew
 * past its checked size reads long and fails.
 */
const readBounded = (descriptor: number): Uint8Array => {
  const buffer = new Uint8Array(MAXIMUM_KEY_FILE_BYTES + 1);
  const fill = (filled: number): number => {
    const count = readSync(
      descriptor,
      buffer,
      filled,
      buffer.length - filled,
      filled,
    );
    return count === 0 || filled + count === buffer.length
      ? filled + count
      : fill(filled + count);
  };
  return buffer.subarray(0, fill(0));
};

/** The key an open descriptor holds, or none when the file is not the one checked. */
const readOpenKey = (descriptor: number, linked: Stats): string | undefined => {
  const opened = fstatSync(descriptor);
  if (!isPrivateKeyFile(opened) || !sameFile(opened, linked)) return undefined;
  const bytes = readBounded(descriptor);
  if (bytes.length !== opened.size) return undefined;
  const text = utf8.decode(bytes);
  return text.endsWith("\n") ? text.slice(0, -1) : text;
};

const isKeyText = (text: string | undefined): text is string =>
  text !== undefined && keyPattern.test(text);

/**
 * Reads the key file under the custody rules: a private parent when the
 * store made one, a private root, a private regular file with one link, the
 * same file after the open, a bounded read and a printable key. Each check
 * fails closed with `unsafeKey`.
 */
const readKeySync = (
  { parent, root }: KeyLocation,
  path: string,
): string | undefined => {
  if (parent !== undefined && !isPrivateDirectory(lstatSync(parent)))
    return undefined;
  if (!isPrivateDirectory(lstatSync(root))) return undefined;
  const linked = lstatSync(path);
  if (!isPrivateKeyFile(linked)) return undefined;
  const descriptor = openSync(path, readFlags);
  try {
    return readOpenKey(descriptor, linked);
  } finally {
    closeSync(descriptor);
  }
};

/**
 * Reads the key fresh on every call with the same checks as the store;
 * anything unexpected fails closed. The read is synchronous: a bounded read
 * of one small local file costs less than the thread-pool round trips of
 * asynchronous calls, which the proxy pays on every request. It blocks the
 * event loop for as long as the file system takes to answer, so the key's
 * root belongs on a local disk.
 */
const readKeyFile = Effect.fn("KeyFile.read")(function* (
  location: KeyLocation,
) {
  const { name, root } = location;
  const text = yield* Effect.try({
    catch: unsafeKey(name),
    try: () => readKeySync(location, join(root, name)),
  }).pipe(Effect.filterOrFail(isKeyText, unsafeKey(name)));
  return Redacted.make(text);
});

export const readGatewayKey = (root: string) =>
  readKeyFile({ name: GATEWAY_KEY_FILE_NAME, root });

const TEMPORARY_SUFFIX = ".tmp";
const temporaryPrefix = (name: KeyFileName): string => `${name}.`;
const isTemporary = (name: KeyFileName, entry: string): boolean =>
  entry.startsWith(temporaryPrefix(name)) && entry.endsWith(TEMPORARY_SUFFIX);

const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

/** A store finishes in well under this; an older temporary file is a crash's. */
const STALE_TEMPORARY_MILLISECONDS = 60_000;

const isStale = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  now: number,
) =>
  fileSystem.stat(path).pipe(
    Effect.map((info) =>
      Option.match(info.mtime, {
        onNone: () => false,
        onSome: (modified) =>
          now - modified.getTime() > STALE_TEMPORARY_MILLISECONDS,
      }),
    ),
    Effect.orElseSucceed(() => false),
  );

/**
 * Removes temporary files a crashed store left behind, so a key linked
 * before the crash has one hard link again and reads. A recent temporary
 * file belongs to a store still running and stays.
 */
const removeStaleTemporaries = (
  fileSystem: FileSystem.FileSystem,
  root: string,
  name: KeyFileName,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const names = yield* fileSystem.readDirectory(root);
    yield* Effect.forEach(
      names
        .filter((entry) => isTemporary(name, entry))
        .map((entry) => join(root, entry)),
      (path) =>
        isStale(fileSystem, path, now).pipe(
          Effect.flatMap((stale) =>
            stale ? fileSystem.remove(path) : Effect.void,
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.mapError(storeFailure(name)));

/**
 * A concurrent store holds a second link to the key until it removes its
 * temporary file, so a read retries briefly before it fails closed.
 */
const readSettledKey = (location: KeyLocation) =>
  readKeyFile(location).pipe(
    Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 8 }),
  );

const writeTemporary = (
  name: KeyFileName,
  path: string,
  key: Redacted.Redacted,
) =>
  Effect.acquireUseRelease(
    promised(name, () => open(path, createFlags, 0o600)),
    (handle) => writeKey(name, handle, key),
    (handle) => closeHandle(name, handle),
  );

/**
 * Makes the new entries in a directory durable, opening it without following
 * a link; Windows has no directory handle.
 */
const syncDirectory = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
  name: KeyFileName,
) =>
  process.platform === "win32"
    ? Effect.void
    : Effect.scoped(
        fileSystem
          .open(directory, { flag: "r", noFollow: true })
          .pipe(Effect.flatMap((handle) => handle.sync)),
      ).pipe(Effect.mapError(storeFailure(name)));

/**
 * Writes the key to a fresh temporary file, syncs it, then links it onto its
 * name. The link fails if a key exists, so the first key stays and a reader
 * never sees a partial file. Returns what it did.
 */
const linkNewKey = Effect.fn("KeyFile.link")(function* (
  root: string,
  name: KeyFileName,
  key: Redacted.Redacted,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const crypto = yield* SecureRandom.SecureRandom;
  const suffix = yield* crypto
    .uuidV4()
    .pipe(Effect.mapError(storeFailure(name)));
  const temporary = join(
    root,
    `${temporaryPrefix(name)}${suffix}${TEMPORARY_SUFFIX}`,
  );
  const linked = yield* writeTemporary(name, temporary, key).pipe(
    Effect.andThen(
      fileSystem.link(temporary, join(root, name)).pipe(
        Effect.as(true),
        Effect.catchIf(isAlreadyExists, () => Effect.succeed(false)),
        Effect.mapError(storeFailure(name)),
      ),
    ),
    Effect.ensuring(fileSystem.remove(temporary).pipe(Effect.ignore)),
  );
  yield* syncDirectory(fileSystem, root, name);
  return linked;
});

/**
 * Stores the key unless the Connection already holds a valid one, so a
 * retried creation never replaces the first key. Returns what it did.
 */
const storeKeyFile = Effect.fn("KeyFile.store")(function* (
  location: KeyLocation,
  key: Redacted.Redacted,
) {
  const { name, root } = location;
  yield* requirePrivateRoot(root, storeFailure(name));
  const fileSystem = yield* FileSystem.FileSystem;
  yield* removeStaleTemporaries(fileSystem, root, name);
  const stored = yield* linkNewKey(root, name, key);
  yield* readSettledKey(location);
  return stored ? ("stored" as const) : ("kept" as const);
});

export const storeGatewayKey = (root: string, key: Redacted.Redacted) =>
  storeKeyFile({ name: GATEWAY_KEY_FILE_NAME, root }, key);

const SAFE_OWNER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** Where the store keeps keys: each Connection's root, and each trigger's when the store holds triggers. */
type KeyDirectories = {
  readonly accounts: string;
  readonly triggers?: string;
};

/**
 * A key's file: its name, the owner's root that holds it, and the directory
 * the store made to hold such roots, which it checks as it checks a root.
 */
type KeyLocation = {
  readonly name: KeyFileName;
  readonly parent?: string;
  readonly root: string;
};

const locateIn = (
  { accounts, triggers }: KeyDirectories,
  ref: SecretRef,
): KeyLocation | undefined => {
  if (!SAFE_OWNER_ID.test(ref.id)) return undefined;
  if (ref.scope === "connection" && isConnectionKeyName(ref.name))
    return { name: ref.name, root: join(accounts, ref.id) };
  return ref.scope === "trigger" &&
    ref.name === TRIGGER_SECRET_FILE_NAME &&
    triggers !== undefined
    ? {
        name: TRIGGER_SECRET_FILE_NAME,
        parent: triggers,
        root: join(triggers, ref.id),
      }
    : undefined;
};

/** The directory and file name a ref names, or a refusal of any other ref. */
const locate = (
  directories: KeyDirectories,
  ref: SecretRef,
): Effect.Effect<KeyLocation, NodeRuntimeError> => {
  const location = locateIn(directories, ref);
  return location === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "storage_failed",
          directories.triggers === undefined
            ? "The owner-only file store holds gateway keys and GitHub App keys only."
            : "The owner-only file store holds gateway keys, GitHub App keys and trigger signing secrets only.",
        ),
      )
    : Effect.succeed(location);
};

/**
 * Makes one owner-private directory, or keeps one that exists for the
 * caller to check, and syncs its parent either way, so the entry outlives a
 * power loss: a put that failed after the make left the entry unsynced, and
 * its retry syncs it before it answers.
 */
const makePrivateDirectory = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  name: KeyFileName,
) =>
  fileSystem.makeDirectory(path, { mode: 0o700 }).pipe(
    Effect.catchIf(isAlreadyExists, () => Effect.void),
    Effect.mapError(storeFailure(name)),
    Effect.andThen(syncDirectory(fileSystem, dirname(path), name)),
  );

/**
 * Makes a trigger's root owner-private on its first key, one level at a
 * time: the triggers directory, checked private before any use, then the
 * trigger's root. The Connection's creation makes a Connection's root, so
 * the store makes a trigger's alone, and then checks either root under the
 * same rules.
 */
const makeTriggerRoot = ({ name, parent, root }: KeyLocation) =>
  parent === undefined
    ? Effect.void
    : FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          makePrivateDirectory(fileSystem, parent, name).pipe(
            Effect.andThen(requirePrivateRoot(parent, storeFailure(name))),
            Effect.andThen(makePrivateDirectory(fileSystem, root, name)),
          ),
        ),
      );

const putKey = (
  directories: KeyDirectories,
  ref: SecretRef,
  value: Redacted.Redacted,
) =>
  Redacted.value(value).length > MAXIMUM_KEY_BYTES
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The key is over the ${String(MAXIMUM_KEY_BYTES)}-byte limit of the owner-only file store.`,
        ),
      )
    : locate(directories, ref).pipe(
        Effect.tap(makeTriggerRoot),
        Effect.flatMap((location) => storeKeyFile(location, value)),
      );

/**
 * This file custody as a `SecretStore`: each Connection's key sits in the
 * Connection's own root under `accountsDirectory`, as it always has, and,
 * with a `triggersDirectory`, each Routine trigger's signing secret in the
 * trigger's own root under it. It refuses any other name, any id that
 * could leave its directory and any key over the size bound, before it
 * writes. The caller supplies the file system and the random source, and the
 * store keeps them.
 */
export const makeGatewayFileSecretStore = (
  accountsDirectory: string,
  triggersDirectory?: string,
): Effect.Effect<
  SecretStoreService,
  never,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.context<FileSystem.FileSystem | SecureRandom.SecureRandom>().pipe(
    Effect.map((services): SecretStoreService => {
      const directories: KeyDirectories = {
        accounts: accountsDirectory,
        ...(triggersDirectory === undefined
          ? {}
          : { triggers: triggersDirectory }),
      };
      return {
        get: (ref) =>
          locate(directories, ref).pipe(Effect.flatMap(readKeyFile)),
        holdsNamedSecrets: false,
        maximumBytes: MAXIMUM_KEY_BYTES,
        put: (ref, value) =>
          putKey(directories, ref, value).pipe(Effect.provideContext(services)),
      };
    }),
  );

/** Where a gateway Connection sends requests, with its key read now. */
export type GatewayAccess = {
  readonly baseUrl: string;
  readonly key: Redacted.Redacted;
};

/** A refusal that names the Connection, so the operator knows which account to fix. */
const refusal = (
  connection: Connection,
  code: NodeRuntimeErrorCode,
  reason: string,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    code,
    `The API key of gateway connection '${connection.name}' cannot be used: ${reason}`,
  );

/**
 * A key a Connection references in the Node's environment, read at this launch
 * from the Node's own configuration provider. Maia keeps no copy.
 */
const readEnvironmentKey = (connection: Connection, name: string) =>
  Config.Redacted(name).pipe(
    Effect.mapError(() =>
      refusal(
        connection,
        "configuration_invalid",
        `the environment variable ${name} is not set on this Node.`,
      ),
    ),
    Effect.map((value) => Redacted.value(value).trim()),
    Effect.filterOrFail(
      (text) => keyPattern.test(text),
      () =>
        refusal(
          connection,
          "configuration_invalid",
          `the environment variable ${name} does not hold one line of 8 to ${String(MAXIMUM_KEY_BYTES)} printable characters.`,
        ),
    ),
    Effect.map((text) => Redacted.make(text)),
  );

/** A key held in the Node's secret store; a failure names the Connection. */
const readStoredKey = (
  secrets: SecretStoreService | undefined,
  connection: Connection,
) =>
  secrets === undefined
    ? Effect.fail(
        refusal(
          connection,
          "command_not_implemented",
          "this Node has no secret store for gateway keys.",
        ),
      )
    : secrets
        .get(gatewayKeyRef(connection.connectionId))
        .pipe(
          Effect.mapError((error) =>
            refusal(connection, error.code, error.message),
          ),
        );

/**
 * The gateway a Connection names with its key, read now from the environment
 * variable it references or from the secret store; none for a vendor account.
 * An incomplete record, or an unreadable key, fails closed with a
 * refusal that names the Connection.
 */
export const readGatewayAccess = (
  secrets: SecretStoreService | undefined,
  connection: Connection,
): Effect.Effect<Option.Option<GatewayAccess>, NodeRuntimeError> => {
  if (connection.executor !== "gateway") return Effect.succeedNone;
  const { configRoot, gateway } = connection;
  if (gateway === undefined || configRoot.kind !== "maia-managed")
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The gateway connection record is incomplete.",
      ),
    );
  const key =
    gateway.keyEnv === undefined
      ? readStoredKey(secrets, connection)
      : readEnvironmentKey(connection, gateway.keyEnv);
  return key.pipe(
    Effect.map((found) =>
      Option.some({ baseUrl: gateway.baseUrl, key: found }),
    ),
  );
};
