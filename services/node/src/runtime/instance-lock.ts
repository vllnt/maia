import { constants, type Dir, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  opendir,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { Context, Effect, Layer, Option, Schema } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "./errors/index.js";
import type { ResolvedProfilePaths } from "./profile-paths.js";

const MAX_ACQUIRE_ATTEMPTS = 64;
const MAX_LOCK_BYTES = 1024;
const MAX_PROFILE_DIRECTORY_ENTRIES = 128;
const OWNER_FILE_SUFFIX = ".owner.json";
const PREPARED_CLAIM_MARKER = ".claim-";
const LOCK_DIRECTORY_CHANGED = Symbol("LockDirectoryChanged");
const instanceMetadataSchema = Schema.Struct({
  instanceId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  startedAt: Schema.String.check(
    Schema.isMinLength(20),
    Schema.isMaxLength(64),
  ),
});
const decodeMetadata = Schema.decodeUnknownEffect(
  Schema.fromJsonString(instanceMetadataSchema),
  { onExcessProperty: "error" },
);

export type InstanceMetadata = typeof instanceMetadataSchema.Type;

export type InstanceLockResource = {
  readonly release: Effect.Effect<void>;
};

export type ProcessOwnedLockResource = {
  readonly release: Effect.Effect<void, NodeRuntimeError>;
};

type LockClaim =
  | { readonly entries: readonly string[]; readonly state: "contended" }
  | { readonly owner: LockOwner; readonly state: "complete" }
  | { readonly state: "changing" }
  | { readonly state: "incomplete" }
  | { readonly state: "missing" };

type LockOwner = {
  readonly entry: string;
  readonly instanceId: string;
  readonly pid: number;
};

class LockDirectoryChangedError extends Error {
  constructor() {
    super("The Maia instance lock changed while it was inspected.");
    this.name = "LockDirectoryChangedError";
  }
}

type LockDirectoryGeneration = {
  readonly dev: number;
  readonly ino: number;
};

type LockRemovalOperation = "lock_rmdir" | "owner_unlink";

class LockRemovalFailure extends Error {
  readonly code: string;
  readonly operation: LockRemovalOperation;

  constructor(error: unknown, operation: LockRemovalOperation) {
    super("A Maia lock removal operation failed.");
    this.name = "LockRemovalFailure";
    this.code =
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code.slice(0, 64)
        : "UNKNOWN";
    this.operation = operation;
  }
}

const isNodeErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const ownerFileName = (metadata: InstanceMetadata): string =>
  `${String(metadata.pid)}-${metadata.instanceId}${OWNER_FILE_SUFFIX}`;

const legacyOwnerFileName = (instanceId: string): string =>
  `${instanceId}${OWNER_FILE_SUFFIX}`;

const parseOwnerFileName = (entry: string): LockOwner | undefined => {
  if (!entry.endsWith(OWNER_FILE_SUFFIX)) return;
  const identity = entry.slice(0, -OWNER_FILE_SUFFIX.length);
  const separator = identity.indexOf("-");
  if (separator <= 0 || separator === identity.length - 1) return;
  const rawPid = identity.slice(0, separator);
  if (!/^[1-9][0-9]*$/u.test(rawPid)) return;
  const pid = Number(rawPid);
  const instanceId = identity.slice(separator + 1);
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    String(pid) !== rawPid ||
    instanceId.length === 0 ||
    instanceId.length > 128
  ) {
    return;
  }
  return { entry, instanceId, pid };
};

const ownerPath = (lockPath: string, entry: string): string =>
  `${lockPath}/${entry}`;

const openReadFlags =
  constants.O_RDONLY |
  (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);

export const validateOwnerMetadata = (
  metadata: Stats,
): "changing" | "valid" => {
  if (!metadata.isFile()) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia lock owner claim is unsafe.",
    );
  }
  if (
    typeof process.getuid === "function" &&
    metadata.uid !== process.getuid()
  ) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia lock owner claim belongs to another user.",
    );
  }
  if (metadata.nlink === 0) return "changing";
  if (metadata.nlink !== 1) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia lock owner claim is unsafe.",
    );
  }
  return "valid";
};

const validateOwnedDirectory = async (path: string): Promise<Stats> => {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia instance lock is not a directory.",
    );
  }
  if (
    typeof process.getuid === "function" &&
    metadata.uid !== process.getuid()
  ) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia instance lock belongs to another user.",
    );
  }
  return metadata;
};

const toLockDirectoryGeneration = (
  metadata: Stats,
): LockDirectoryGeneration => ({ dev: metadata.dev, ino: metadata.ino });

const isSameLockDirectoryGeneration = (
  left: LockDirectoryGeneration,
  right: LockDirectoryGeneration,
): boolean => left.dev === right.dev && left.ino === right.ino;

export const readLockDirectoryGeneration = async (
  lockPath: string,
): Promise<LockDirectoryGeneration | undefined> => {
  try {
    return toLockDirectoryGeneration(await validateOwnedDirectory(lockPath));
  } catch (error) {
    if (isNodeErrorCode(error, "ENOENT")) return;
    throw error;
  }
};

type OwnerRemovalReconciliation = {
  readonly expectedGeneration: LockDirectoryGeneration;
  readonly operationError: unknown;
  readonly ownerEntry: string;
};

export const reconcileOwnerRemoval = async (
  lockPath: string,
  input: OwnerRemovalReconciliation,
): Promise<void> => {
  try {
    const currentGeneration = await readLockDirectoryGeneration(lockPath);
    if (
      currentGeneration === undefined ||
      !isSameLockDirectoryGeneration(
        currentGeneration,
        input.expectedGeneration,
      )
    ) {
      return;
    }
    try {
      const metadata = await lstat(ownerPath(lockPath, input.ownerEntry));
      if (validateOwnerMetadata(metadata) === "changing") return;
    } catch (error) {
      if (isNodeErrorCode(error, "ENOENT")) return;
      throw error;
    }
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw input.operationError;
  }
  throw input.operationError;
};

export const reconcileLockRemoval = async (
  lockPath: string,
  expectedGeneration: LockDirectoryGeneration,
  operationError: unknown,
): Promise<void> => {
  try {
    const currentGeneration = await readLockDirectoryGeneration(lockPath);
    if (
      currentGeneration === undefined ||
      !isSameLockDirectoryGeneration(currentGeneration, expectedGeneration)
    ) {
      return;
    }
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw operationError;
  }
  if (
    isNodeErrorCode(operationError, "ENOENT") ||
    isNodeErrorCode(operationError, "ENOTEMPTY") ||
    isNodeErrorCode(operationError, "EEXIST")
  ) {
    return;
  }
  throw operationError;
};

const closeDirectory = async (directory: Dir): Promise<void> => {
  try {
    await directory.close();
  } catch (error) {
    if (!isNodeErrorCode(error, "ERR_DIR_CLOSED")) throw error;
  }
};

const readDirectoryNames = async (
  directory: Dir,
  remaining: number,
  names: readonly string[] = [],
): Promise<readonly string[]> => {
  if (remaining === 0) return names;
  const entry = await directory.read();
  return entry === null
    ? names
    : readDirectoryNames(directory, remaining - 1, [...names, entry.name]);
};

const readOwnedDirectoryEntries = async (
  path: string,
  maximum: number,
): Promise<readonly string[]> => {
  const before = await validateOwnedDirectory(path);
  const directory = await opendir(path, { bufferSize: 1 });
  let entries: readonly string[];
  try {
    entries = await readDirectoryNames(directory, maximum);
  } finally {
    await closeDirectory(directory);
  }
  const after = await validateOwnedDirectory(path);
  if (before.dev !== after.dev || before.ino !== after.ino) {
    throw new LockDirectoryChangedError();
  }
  return entries;
};

const readBoundedDirectoryEntries = async (
  path: string,
): Promise<readonly string[]> => readOwnedDirectoryEntries(path, 2);

const readBoundedOwner = async (path: string): Promise<string> => {
  const handle = await open(path, openReadFlags);
  try {
    const metadata = await handle.stat();
    if (validateOwnerMetadata(metadata) === "changing") {
      throw new LockDirectoryChangedError();
    }
    const buffer = Buffer.alloc(MAX_LOCK_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_LOCK_BYTES) {
      throw makeNodeRuntimeError(
        "path_invalid",
        "The Maia lock owner claim is oversized.",
      );
    }
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
};

const readLockEntries = (lockPath: string) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(error, "path_invalid", "Could not read the lock."),
    try: async () => {
      try {
        return await readBoundedDirectoryEntries(lockPath);
      } catch (error) {
        if (isNodeErrorCode(error, "ENOENT")) return;
        if (error instanceof LockDirectoryChangedError) {
          return LOCK_DIRECTORY_CHANGED;
        }
        throw error;
      }
    },
  });

const ownerEntryFrom = (entries: readonly string[]) => {
  const entry = entries[0];
  return entries.length === 1 && entry?.endsWith(OWNER_FILE_SUFFIX)
    ? Effect.succeed(entry)
    : Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The Maia instance lock contains unexpected entries.",
        ),
      );
};

const decodeOwnerMetadata = (contents: string) =>
  decodeMetadata(contents).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "path_invalid",
        "The Maia instance lock metadata is invalid.",
      ),
    ),
  );

const readOwnerContents = async (path: string): Promise<string | undefined> => {
  try {
    return await readBoundedOwner(path);
  } catch (error) {
    if (
      isNodeErrorCode(error, "ENOENT") ||
      error instanceof LockDirectoryChangedError
    ) {
      return;
    }
    throw error;
  }
};

const invalidOwnerIdentity = (message: string) =>
  Effect.fail(makeNodeRuntimeError("path_invalid", message));

const validateDecodedOwner = (
  entry: string,
  identity: LockOwner | undefined,
  decoded: Option.Option<InstanceMetadata>,
): Effect.Effect<LockOwner, NodeRuntimeError> => {
  if (Option.isNone(decoded)) {
    return identity === undefined
      ? invalidOwnerIdentity("The Maia instance lock metadata is invalid.")
      : Effect.succeed(identity);
  }
  const metadata = decoded.value;
  if (
    entry !== ownerFileName(metadata) &&
    entry !== legacyOwnerFileName(metadata.instanceId)
  ) {
    return invalidOwnerIdentity(
      "The Maia instance lock owner identity is inconsistent.",
    );
  }
  return Effect.succeed({
    entry,
    instanceId: metadata.instanceId,
    pid: metadata.pid,
  });
};

export const readOwnerMetadata = Effect.fn("InstanceLock.readOwner")(function* (
  lockPath: string,
  entry: string,
): Effect.fn.Return<Option.Option<LockOwner>, NodeRuntimeError> {
  const contents = yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(error, "path_invalid", "Could not read the lock."),
    try: () => readOwnerContents(`${lockPath}/${entry}`),
  });
  if (contents === undefined) return Option.none();
  const identity = parseOwnerFileName(entry);
  const decoded = yield* decodeOwnerMetadata(contents).pipe(
    Effect.map(Option.some),
    Effect.catch((error) =>
      identity === undefined
        ? Effect.fail(error)
        : Effect.succeed(Option.none()),
    ),
  );
  return Option.some(yield* validateDecodedOwner(entry, identity, decoded));
});

const inspectClaim = Effect.fn("InstanceLock.inspectClaim")(function* (
  lockPath: string,
): Effect.fn.Return<LockClaim, NodeRuntimeError> {
  const entries = yield* readLockEntries(lockPath);
  if (entries === undefined) return { state: "missing" };
  if (entries === LOCK_DIRECTORY_CHANGED) return { state: "changing" };
  if (entries.length === 0) return { state: "incomplete" };
  if (
    entries.length > 1 &&
    entries.every((entry) => entry.endsWith(OWNER_FILE_SUFFIX))
  ) {
    return { entries, state: "contended" };
  }
  const entry = yield* ownerEntryFrom(entries);
  const metadata = yield* readOwnerMetadata(lockPath, entry);
  if (Option.isNone(metadata)) return { state: "changing" };
  return { owner: metadata.value, state: "complete" };
});

const removePreparedClaim = async (path: string): Promise<void> => {
  await unlink(path).catch((error: unknown) => {
    if (!isNodeErrorCode(error, "ENOENT")) throw error;
  });
};

const waitAtTestPreparedClaimBarrier = async (
  lockPath: string,
  pid: number,
): Promise<void> => {
  if (
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_PREPARED_CLAIM_BARRIER !== "1"
  ) {
    return;
  }
  const path = `${lockPath}.prepared-${String(pid)}.barrier`;
  const handle = await open(path, "wx", 0o600);
  await handle.close();
  await new Promise<never>(() => {
    // A real test process stays at the post-prepare boundary until SIGKILL.
  });
};

const writePreparedClaim = async (
  path: string,
  metadata: InstanceMetadata,
): Promise<void> => {
  const handle = await open(path, "wx", 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(metadata)}\n`, "utf8");
      // The claim is process-owned, not durable user state. Once rename makes
      // the complete cached contents visible, a live process can own the lock;
      // after a crash, the next process reclaims prepared or installed claims
      // by checking process liveness. A stable-storage flush adds an unrelated
      // filesystem tail to authenticated readiness.
      if (process.platform !== "win32") await handle.chmod(0o600);
    } finally {
      await handle.close();
    }
  } catch (error) {
    await handle.close().catch(() => false);
    await removePreparedClaim(path);
    throw error;
  }
};

const createLockDirectory = async (lockPath: string): Promise<boolean> => {
  try {
    await mkdir(lockPath, { mode: 0o700 });
    return true;
  } catch (error) {
    if (isNodeErrorCode(error, "EEXIST")) return false;
    throw error;
  }
};

const isInstallContentionError = (error: unknown): boolean =>
  ["EEXIST", "EINVAL", "ENOENT", "ENOTDIR"].some((code) =>
    isNodeErrorCode(error, code),
  );

export const installPreparedClaim = async (
  preparedPath: string,
  destinationPath: string,
): Promise<boolean> => {
  try {
    await rename(preparedPath, destinationPath);
    return true;
  } catch (error) {
    if (isInstallContentionError(error)) return false;
    throw error;
  }
};

const hasSoleInstalledOwner = async (
  lockPath: string,
  installedOwner: string,
): Promise<boolean> => {
  try {
    const entries = await readBoundedDirectoryEntries(lockPath);
    return entries.length === 1 && entries[0] === installedOwner;
  } catch (error) {
    if (error instanceof LockDirectoryChangedError) return false;
    throw error;
  }
};

const removeContestedInstall = async (
  lockPath: string,
  installedOwner: string,
): Promise<void> => {
  await unlink(ownerPath(lockPath, installedOwner)).catch((error: unknown) => {
    if (!isNodeErrorCode(error, "ENOENT")) throw error;
  });
  await rmdir(lockPath).catch((error: unknown) => {
    if (
      !isNodeErrorCode(error, "ENOENT") &&
      !isNodeErrorCode(error, "ENOTEMPTY") &&
      !isNodeErrorCode(error, "EEXIST")
    ) {
      throw error;
    }
  });
};

const claimLock = async (
  lockPath: string,
  metadata: InstanceMetadata,
): Promise<boolean> => {
  const preparedPath = `${lockPath}${PREPARED_CLAIM_MARKER}${String(metadata.pid)}-${metadata.instanceId}`;
  const installedOwner = ownerFileName(metadata);
  let installed = false;
  try {
    await writePreparedClaim(preparedPath, metadata);
    await waitAtTestPreparedClaimBarrier(lockPath, metadata.pid);
    if (!(await createLockDirectory(lockPath))) return false;
    if (
      !(await installPreparedClaim(
        preparedPath,
        `${lockPath}/${installedOwner}`,
      ))
    )
      return false;
    installed = true;
    if (!(await hasSoleInstalledOwner(lockPath, installedOwner))) {
      await removeContestedInstall(lockPath, installedOwner);
      return false;
    }
    return true;
  } finally {
    if (!installed) await removePreparedClaim(preparedPath);
  }
};

const writeExclusive = (lockPath: string, metadata: InstanceMetadata) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(error, "internal_error", "Could not claim the lock."),
    try: () => claimLock(lockPath, metadata),
  });

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isNodeErrorCode(error, "ESRCH");
  }
};

type PreparedClaim = {
  readonly path: string;
  readonly pid: number;
};

const parsePreparedClaim = (
  lockPath: string,
  entry: string,
): PreparedClaim | undefined => {
  const prefix = `${basename(lockPath)}${PREPARED_CLAIM_MARKER}`;
  if (!entry.startsWith(prefix)) return;
  const identity = entry.slice(prefix.length);
  const separator = identity.indexOf("-");
  if (separator <= 0 || separator === identity.length - 1) return;
  const pid = Number(identity.slice(0, separator));
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  return { path: join(dirname(lockPath), entry), pid };
};

const findPreparedClaims = async (
  lockPath: string,
): Promise<readonly PreparedClaim[]> => {
  const entries = await readOwnedDirectoryEntries(
    dirname(lockPath),
    MAX_PROFILE_DIRECTORY_ENTRIES + 1,
  );
  if (entries.length > MAX_PROFILE_DIRECTORY_ENTRIES) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia profile runtime directory contains too many entries.",
    );
  }
  return entries.flatMap((entry) => {
    const claim = parsePreparedClaim(lockPath, entry);
    return claim === undefined ? [] : [claim];
  });
};

const recoverPreparedClaims = Effect.fn("InstanceLock.recoverPreparedClaims")(
  function* (lockPath: string): Effect.fn.Return<void, NodeRuntimeError> {
    const claims = yield* Effect.tryPromise({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "path_invalid",
          "Could not inspect prepared lock claims.",
        ),
      try: () => findPreparedClaims(lockPath),
    });
    yield* Effect.forEach(
      claims,
      (claim) =>
        isProcessAlive(claim.pid)
          ? Effect.void
          : Effect.tryPromise({
              catch: (error) =>
                asNodeRuntimeError(
                  error,
                  "internal_error",
                  "Could not recover a prepared lock claim.",
                ),
              try: () => removePreparedClaim(claim.path),
            }),
      { concurrency: 8, discard: true },
    );
  },
);

const removeLockDirectory = async (
  lockPath: string,
  generation: LockDirectoryGeneration,
): Promise<void> => {
  try {
    await rmdir(lockPath);
  } catch (error) {
    try {
      await reconcileLockRemoval(lockPath, generation, error);
    } catch (reconciledError) {
      if (reconciledError instanceof NodeRuntimeError) throw reconciledError;
      throw new LockRemovalFailure(error, "lock_rmdir");
    }
  }
};

const removeOwnerEntry = async (
  lockPath: string,
  ownerEntry: string,
  generation: LockDirectoryGeneration,
): Promise<void> => {
  try {
    await unlink(ownerPath(lockPath, ownerEntry));
  } catch (error) {
    try {
      await reconcileOwnerRemoval(lockPath, {
        expectedGeneration: generation,
        operationError: error,
        ownerEntry,
      });
    } catch (reconciledError) {
      if (reconciledError instanceof NodeRuntimeError) throw reconciledError;
      throw new LockRemovalFailure(error, "owner_unlink");
    }
  }
};

const removeEmptyClaimOnDisk = async (lockPath: string): Promise<void> => {
  const generation = await readLockDirectoryGeneration(lockPath);
  if (generation === undefined) return;
  await removeLockDirectory(lockPath, generation);
};

const removeExactStaleClaimOnDisk = async (
  lockPath: string,
  ownerEntry: string,
): Promise<void> => {
  const generation = await readLockDirectoryGeneration(lockPath);
  if (generation === undefined) return;
  await removeOwnerEntry(lockPath, ownerEntry, generation);
  const currentGeneration = await readLockDirectoryGeneration(lockPath);
  if (
    currentGeneration === undefined ||
    !isSameLockDirectoryGeneration(currentGeneration, generation)
  ) {
    return;
  }
  await removeLockDirectory(lockPath, generation);
};

const runLockRemoval = (
  operation: () => Promise<void>,
  publicMessage: string,
) =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof LockRemovalFailure || error instanceof NodeRuntimeError
        ? error
        : asNodeRuntimeError(error, "internal_error", publicMessage),
    try: operation,
  }).pipe(
    Effect.catch((error) =>
      error instanceof LockRemovalFailure
        ? Effect.logError(
            "maia.node.lock_removal_failed",
            new Map<string, unknown>([
              ["code", error.code],
              ["operation", error.operation],
            ]),
          ).pipe(
            Effect.andThen(
              Effect.fail(
                makeNodeRuntimeError("internal_error", publicMessage),
              ),
            ),
          )
        : Effect.fail(error),
    ),
  );

const removeEmptyClaim = (lockPath: string) =>
  runLockRemoval(
    () => removeEmptyClaimOnDisk(lockPath),
    "Could not recover an interrupted lock claim.",
  );

const removeExactStaleClaim = (lockPath: string, ownerEntry: string) =>
  runLockRemoval(
    () => removeExactStaleClaimOnDisk(lockPath, ownerEntry),
    "Could not recover the stale lock claim.",
  );

const suppressReleaseFailure = (
  release: Effect.Effect<void, NodeRuntimeError>,
): Effect.Effect<void> =>
  release.pipe(
    Effect.catch((error) =>
      Effect.logError(
        "maia.node.lock_cleanup_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

const failAcquireLimit = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "already_running",
      "The Maia instance lock is changing too quickly to claim safely.",
      true,
    ),
  );

type RecoverClaimInput = {
  readonly attempt: number;
  readonly claim: LockClaim;
  readonly lockPath: string;
  readonly metadata: InstanceMetadata;
};

const recoverStaleContenders = Effect.fn("InstanceLock.recoverStaleContenders")(
  function* (
    lockPath: string,
    entries: readonly string[],
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const ownerOptions = yield* Effect.all(
      entries.map((entry) => readOwnerMetadata(lockPath, entry)),
    );
    const owners = ownerOptions.flatMap((owner) =>
      Option.isSome(owner) ? [owner.value] : [],
    );
    if (owners.length !== entries.length) return;
    if (owners.some((owner) => isProcessAlive(owner.pid))) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "already_running",
          "Another Maia node already owns this profile.",
          true,
        ),
      );
    }
    yield* Effect.all(
      owners.map((owner) => removeExactStaleClaim(lockPath, owner.entry)),
      { discard: true },
    );
  },
);

const recoverClaim = Effect.fn("InstanceLock.recoverClaim")(function* (
  input: RecoverClaimInput,
): Effect.fn.Return<ProcessOwnedLockResource, NodeRuntimeError> {
  const { attempt, claim, lockPath, metadata } = input;
  if (claim.state === "missing") {
    return yield* acquireAttempt(lockPath, metadata, attempt + 1);
  }
  if (claim.state === "incomplete") {
    yield* removeEmptyClaim(lockPath);
    return yield* acquireAttempt(lockPath, metadata, attempt + 1);
  }
  if (claim.state === "changing") {
    return yield* acquireAttempt(lockPath, metadata, attempt + 1);
  }
  if (claim.state === "contended") {
    yield* recoverStaleContenders(lockPath, claim.entries);
    return yield* acquireAttempt(lockPath, metadata, attempt + 1);
  }
  if (isProcessAlive(claim.owner.pid)) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "already_running",
        "Another Maia node already owns this profile.",
        true,
      ),
    );
  }
  yield* removeExactStaleClaim(lockPath, claim.owner.entry);
  return yield* acquireAttempt(lockPath, metadata, attempt + 1);
});

const acquireAttempt = Effect.fn("InstanceLock.acquireAttempt")(function* (
  lockPath: string,
  metadata: InstanceMetadata,
  attempt: number,
): Effect.fn.Return<ProcessOwnedLockResource, NodeRuntimeError> {
  if (attempt >= MAX_ACQUIRE_ATTEMPTS) {
    return yield* failAcquireLimit();
  }
  if (yield* writeExclusive(lockPath, metadata)) {
    return {
      release: removeExactStaleClaim(lockPath, ownerFileName(metadata)),
    };
  }
  const claim = yield* inspectClaim(lockPath);
  return yield* recoverClaim({ attempt, claim, lockPath, metadata });
});

export const acquireProcessOwnedLock = Effect.fn("ProcessOwnedLock.acquire")(
  function* (
    lockPath: string,
    metadata: InstanceMetadata,
  ): Effect.fn.Return<ProcessOwnedLockResource, NodeRuntimeError> {
    yield* recoverPreparedClaims(lockPath);
    return yield* acquireAttempt(lockPath, metadata, 0);
  },
);

const acquire = Effect.fn("InstanceLock.acquire")(function* (
  paths: ResolvedProfilePaths,
  metadata: InstanceMetadata,
): Effect.fn.Return<InstanceLockResource, NodeRuntimeError> {
  const resource = yield* acquireProcessOwnedLock(paths.lockPath, metadata);
  return { release: suppressReleaseFailure(resource.release) };
});

export class InstanceLock extends Context.Service<
  InstanceLock,
  { readonly acquire: typeof acquire }
>()("@maiaos/node/runtime/InstanceLock") {
  static readonly layer = Layer.succeed(
    InstanceLock,
    InstanceLock.of({ acquire }),
  );
}
