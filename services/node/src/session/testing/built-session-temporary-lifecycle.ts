import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve as resolvePath,
} from "node:path";

import * as Predicate from "effect/Predicate";

import {
  type BuiltSessionRootIdentity,
  captureRootIdentity,
  rootIdentityMatches,
} from "./built-session-execution-record.js";

export type BuiltSessionTemporaryKind = "session-root" | "turn-test-binaries";

export type BuiltSessionTemporaryLifecycleReason =
  | "ambiguous"
  | "broad_path"
  | "in_use"
  | "non_temp"
  | "not_owned"
  | "unknown_path";

export class BuiltSessionTemporaryLifecycleFailure extends Error {
  readonly _tag = "BuiltSessionTemporaryLifecycleFailure";
  readonly path: string;
  readonly reason: BuiltSessionTemporaryLifecycleReason;
  constructor(input: {
    readonly message: string;
    readonly path: string;
    readonly reason: BuiltSessionTemporaryLifecycleReason;
  }) {
    super(input.message);
    this.path = input.path;
    this.reason = input.reason;
  }
}

const BUILT_SESSION_TEMPORARY_SESSION_PREFIXES = [
  "m-s-",
  "maia-session-runtime-",
] as const;
const BUILT_SESSION_TEMPORARY_BINARIES_PREFIX = "maia-turn-test-binaries-";
const BUILT_SESSION_RUNTIME_PATH_PADDING = "x".repeat(128);

const BROAD_PATH_PATTERN = /[*?[\]{}]|\/\.\.(\/|$)/u;

type OwnedTemporaryRecord = {
  handleCount: number;
  readonly identity: BuiltSessionRootIdentity;
  readonly kind: BuiltSessionTemporaryKind;
  readonly markerIdentity: BuiltSessionRootIdentity;
  readonly markerPath: string;
  readonly path: string;
  removed: boolean;
};

type ClassifiedTemporaryPath =
  | {
      readonly kind: BuiltSessionTemporaryKind;
      readonly resolved: string;
    }
  | {
      readonly reason: BuiltSessionTemporaryLifecycleReason;
    };

const ownedTemporaries = new Map<string, OwnedTemporaryRecord>();
const liveChildren = new Map<string, Set<ChildProcess>>();

const isNodeErrorCode = (error: unknown, code: string): boolean =>
  Predicate.isObject(error) && error.code === code;

const refuse = (
  path: string,
  reason: BuiltSessionTemporaryLifecycleReason,
  message: string,
): never => {
  throw new BuiltSessionTemporaryLifecycleFailure({ message, path, reason });
};

const hasClassifiedKind = (
  classified: ClassifiedTemporaryPath,
): classified is {
  readonly kind: BuiltSessionTemporaryKind;
  readonly resolved: string;
} => "kind" in classified;

const temporaryRootPath = async (): Promise<string> => realpath(tmpdir());

const isStrictlyInside = (parent: string, candidate: string): boolean => {
  const relation = relative(parent, candidate);
  return relation !== "" && !relation.startsWith("..") && !isAbsolute(relation);
};

const kindForBasename = (
  name: string,
): BuiltSessionTemporaryKind | undefined => {
  if (name.startsWith(BUILT_SESSION_TEMPORARY_BINARIES_PREFIX)) {
    return "turn-test-binaries";
  }
  if (
    BUILT_SESSION_TEMPORARY_SESSION_PREFIXES.some((prefix) =>
      name.startsWith(prefix),
    )
  ) {
    return "session-root";
  }
  return;
};

export const isBuiltSessionTemporaryName = (name: string): boolean =>
  kindForBasename(name) !== undefined;

const containmentReason = (
  temporaryRoot: string,
  candidate: string,
): BuiltSessionTemporaryLifecycleReason | undefined => {
  if (candidate === temporaryRoot) return "broad_path";
  return isStrictlyInside(temporaryRoot, candidate) ? undefined : "non_temp";
};

const resolveThroughExisting = async (path: string): Promise<string> => {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isNodeErrorCode(error, "ENOENT")) throw error;
  }
  const parent = dirname(path);
  if (parent === path) return path;
  return join(await resolveThroughExisting(parent), basename(path));
};

const classifyPath = async (path: string): Promise<ClassifiedTemporaryPath> => {
  if (typeof path !== "string" || path.length === 0 || !isAbsolute(path)) {
    return { reason: "unknown_path" };
  }
  if (BROAD_PATH_PATTERN.test(path)) return { reason: "broad_path" };
  const temporaryRoot = await temporaryRootPath();
  const resolved = await resolveThroughExisting(resolvePath(path));
  const resolvedReason = containmentReason(temporaryRoot, resolved);
  if (resolvedReason !== undefined) return { reason: resolvedReason };
  const kind = kindForBasename(basename(resolved));
  return kind === undefined ? { reason: "unknown_path" } : { kind, resolved };
};

const lookupOwned = (path: string): OwnedTemporaryRecord | undefined =>
  ownedTemporaries.get(path);

const resolveOwnedRecordSync = (
  path: string,
): OwnedTemporaryRecord | undefined => {
  const direct = lookupOwned(path);
  if (direct !== undefined) return direct;
  if (typeof path !== "string" || path.length === 0) return;
  try {
    return lookupOwned(realpathSync(path));
  } catch {
    return lookupOwned(resolvePath(path));
  }
};

const resolveOwnedRecord = async (
  path: string,
): Promise<OwnedTemporaryRecord | undefined> => {
  const direct = lookupOwned(path);
  if (direct !== undefined) return direct;
  try {
    return lookupOwned(await realpath(path));
  } catch {
    return resolveOwnedRecordSync(path);
  }
};

const childrenFor = (path: string): Set<ChildProcess> => {
  const existing = liveChildren.get(path);
  if (existing !== undefined) return existing;
  const created = new Set<ChildProcess>();
  liveChildren.set(path, created);
  return created;
};

const liveTrackedChildren = (path: string): readonly ChildProcess[] => {
  const tracked = liveChildren.get(path);
  if (tracked === undefined) return [];
  return [...tracked].filter(
    (child) => child.exitCode === null && child.signalCode === null,
  );
};

const liveTrackedPids = (path: string): readonly number[] =>
  liveTrackedChildren(path).flatMap((child) =>
    child.pid === undefined ? [] : [child.pid],
  );

export const listBuiltSessionTemporaryOccupants = (
  path: string,
): readonly number[] => {
  const record = resolveOwnedRecordSync(path);
  if (record === undefined || record.removed) return [];
  return liveTrackedPids(record.path).toSorted((left, right) => left - right);
};

const assertIdle = (record: OwnedTemporaryRecord): void => {
  if (record.handleCount > 0 || liveTrackedChildren(record.path).length > 0) {
    refuse(
      record.path,
      "in_use",
      "Temporary cleanup refused while a handle or process still uses the directory.",
    );
  }
};

const rollbackCreated = async (path: string): Promise<void> => {
  await rm(path, { force: true, recursive: true });
};

const refuseCreated = async (
  path: string,
  reason: BuiltSessionTemporaryLifecycleReason,
  message: string,
): Promise<never> => {
  await rollbackCreated(path);
  return refuse(path, reason, message);
};

const resolveCreatedDirectory = async (
  path: string,
  kind: BuiltSessionTemporaryKind,
): Promise<string> => {
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    return refuseCreated(
      path,
      "ambiguous",
      "Temporary creation failed closed on a non-directory or symbolic link.",
    );
  }
  const resolved = await realpath(path);
  const classified = await classifyPath(resolved);
  if (!hasClassifiedKind(classified) || classified.kind !== kind) {
    return refuseCreated(
      resolved,
      hasClassifiedKind(classified) ? "ambiguous" : classified.reason,
      "Temporary creation failed closed because the path is not an owned temporary directory.",
    );
  }
  return resolved;
};

const writeOwnershipMarker = async (root: string): Promise<string> => {
  const markerPath = join(root, `.maia-test-owner-${randomUUID()}`);
  try {
    await writeFile(markerPath, "owned\n", { flag: "wx", mode: 0o600 });
    return markerPath;
  } catch {
    return refuseCreated(
      root,
      "ambiguous",
      "Temporary creation failed closed because its ownership marker could not be created.",
    );
  }
};

const registerOwned = async (
  path: string,
  kind: BuiltSessionTemporaryKind,
): Promise<string> => {
  const resolved = await resolveCreatedDirectory(path, kind);
  const identity = captureRootIdentity(resolved, true);
  if (identity.symbolicLink) {
    return refuseCreated(
      resolved,
      "ambiguous",
      "Temporary creation failed closed on a symbolic link.",
    );
  }
  const markerPath = await writeOwnershipMarker(resolved);
  ownedTemporaries.set(resolved, {
    handleCount: 0,
    identity,
    kind,
    markerIdentity: captureRootIdentity(markerPath, true),
    markerPath,
    path: resolved,
    removed: false,
  });
  return resolved;
};

const createOwned = async (prefix: string): Promise<string> => {
  const kind = kindForBasename(prefix);
  if (kind === undefined) {
    return refuse(
      prefix,
      "unknown_path",
      "Temporary creation failed closed on an unknown prefix.",
    );
  }
  const created = await mkdtemp(join(await temporaryRootPath(), prefix));
  return registerOwned(created, kind);
};

export const createOwnedBuiltSessionRoot = (): Promise<string> =>
  createOwned("m-s-");

export const createOwnedBuiltSessionRuntime = (): Promise<string> =>
  createOwned(`maia-session-runtime-${BUILT_SESSION_RUNTIME_PATH_PADDING}`);

export const createOwnedTurnTestBinariesDirectory = (): Promise<string> =>
  createOwned("maia-turn-test-binaries-");

export type OwnedBuiltSessionTemporary = {
  readonly handleCount: number;
  readonly kind: BuiltSessionTemporaryKind;
  readonly path: string;
  readonly removed: boolean;
};

const projectOwned = (
  record: OwnedTemporaryRecord,
): OwnedBuiltSessionTemporary => ({
  handleCount: record.handleCount,
  kind: record.kind,
  path: record.path,
  removed: record.removed,
});

export const inspectOwnedBuiltSessionTemporary = (
  path: string,
): OwnedBuiltSessionTemporary | undefined => {
  const record = resolveOwnedRecordSync(path) ?? lookupOwned(path);
  return record === undefined ? undefined : projectOwned(record);
};

export const listOwnedBuiltSessionTemporaries =
  (): readonly OwnedBuiltSessionTemporary[] =>
    [...ownedTemporaries.values()].map(projectOwned);

const requireOwnedRecord = async (
  path: string,
  action: string,
): Promise<OwnedTemporaryRecord> => {
  const record = await resolveOwnedRecord(path);
  if (record === undefined || record.removed) {
    return refuse(
      path,
      "not_owned",
      `Temporary ${action} failed closed because the directory is not owned by this test process.`,
    );
  }
  return record;
};

export const retainOwnedBuiltSessionTemporary = async (
  path: string,
): Promise<void> => {
  const record = await requireOwnedRecord(path, "retain");
  record.handleCount += 1;
};

export const releaseOwnedBuiltSessionTemporary = async (
  path: string,
): Promise<void> => {
  const record = await requireOwnedRecord(path, "release");
  if (record.handleCount < 1) {
    refuse(
      record.path,
      "ambiguous",
      "Temporary release failed closed because no handle is retained.",
    );
  }
  record.handleCount -= 1;
};

export const assertOwnedBuiltSessionRoot = (path: string): void => {
  const record = resolveOwnedRecordSync(path);
  if (record === undefined || record.removed) {
    return refuse(
      path,
      "not_owned",
      "Built-session start failed closed because the root is not owned by this test process.",
    );
  }
  if (record.kind !== "session-root") {
    return refuse(
      record.path,
      "ambiguous",
      "Built-session start failed closed because the owned path is not a session root.",
    );
  }
};

export const trackOwnedBuiltSessionChild = (
  path: string,
  child: ChildProcess,
): void => {
  assertOwnedBuiltSessionRoot(path);
  const record = resolveOwnedRecordSync(path);
  if (record === undefined || record.removed) {
    return refuse(
      path,
      "not_owned",
      "Child tracking failed closed because the directory is not owned by this test process.",
    );
  }
  const tracked = childrenFor(record.path);
  tracked.add(child);
  if (child.exitCode !== null || child.signalCode !== null) {
    tracked.delete(child);
    return;
  }
  child.once("exit", () => {
    tracked.delete(child);
  });
};

const lookupOwnedDirectOrResolved = async (
  path: string,
): Promise<OwnedTemporaryRecord | undefined> => {
  const direct = lookupOwned(path);
  if (direct !== undefined) return direct;
  try {
    return lookupOwned(await realpath(path));
  } catch {
    return resolveOwnedRecordSync(path);
  }
};

const requireRemovableRecord = async (
  path: string,
): Promise<OwnedTemporaryRecord> => {
  const owned = await lookupOwnedDirectOrResolved(path);
  if (owned !== undefined) return owned;
  const classified = await classifyPath(path);
  if (!hasClassifiedKind(classified)) {
    return refuse(
      path,
      classified.reason,
      "Temporary cleanup failed closed on an unowned, non-temp, or broad path.",
    );
  }
  return refuse(
    classified.resolved,
    "not_owned",
    "Temporary cleanup refused a pre-existing or unowned directory.",
  );
};

const ownedIdentityMatches = (record: OwnedTemporaryRecord): boolean =>
  rootIdentityMatches({
    expected: record.identity,
    rootPath: record.path,
  }) &&
  rootIdentityMatches({
    expected: record.markerIdentity,
    rootPath: record.markerPath,
  });

const deleteOwnedDirectory = async (
  record: OwnedTemporaryRecord,
): Promise<void> => {
  assertIdle(record);
  try {
    lstatSync(record.path);
  } catch (error) {
    if (isNodeErrorCode(error, "ENOENT")) {
      record.removed = true;
      return;
    }
    throw error;
  }
  if (!ownedIdentityMatches(record)) {
    refuse(
      record.path,
      "ambiguous",
      "Temporary cleanup failed closed because the directory identity no longer matches.",
    );
  }
  await rm(record.path, { force: true, recursive: true });
  record.removed = true;
};

export const removeOwnedBuiltSessionTemporary = async (
  path: string,
): Promise<void> => {
  const record = await requireRemovableRecord(path);
  if (record.removed) return;
  await deleteOwnedDirectory(record);
};

const requireBinariesRecord = async (
  path: string,
): Promise<OwnedTemporaryRecord> => {
  const record = await resolveOwnedRecord(path);
  if (record === undefined) {
    return refuse(
      path,
      "not_owned",
      "Binaries cleanup refused a pre-existing or unowned directory.",
    );
  }
  if (record.kind !== "turn-test-binaries") {
    return refuse(
      record.path,
      "ambiguous",
      "Binaries cleanup failed closed because the directory is not a binaries cache.",
    );
  }
  return record;
};

const hasLiveSessionNode = (): boolean =>
  [...ownedTemporaries.values()].some(
    (candidate) =>
      candidate.kind === "session-root" &&
      !candidate.removed &&
      liveTrackedChildren(candidate.path).length > 0,
  );

export const disposeOwnedTurnTestBinaries = async (
  path: string,
): Promise<void> => {
  const record = await requireBinariesRecord(path);
  if (hasLiveSessionNode()) {
    refuse(
      record.path,
      "in_use",
      "Binaries cleanup refused while a built-session node still uses the cache.",
    );
  }
  await removeOwnedBuiltSessionTemporary(record.path);
};

const removeRemaining = async (
  records: readonly OwnedTemporaryRecord[],
  remove: (record: OwnedTemporaryRecord) => Promise<void>,
): Promise<void> => {
  if (records.length === 0) return;
  const [head, ...tail] = records;
  if (head === undefined) return;
  await remove(head);
  await removeRemaining(tail, remove);
};

const waitForChildExit = (child: ChildProcess): Promise<void> =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => {
        child.once("exit", () => {
          resolve();
        });
      });

const reapTrackedChildren = async (path: string): Promise<void> => {
  await Promise.all(
    liveTrackedChildren(path).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      await waitForChildExit(child);
    }),
  );
};

export const reapOwnedBuiltSessionRoot = (path: string): Promise<void> =>
  reapTrackedChildren(path);

export const reapOwnedBuiltSessionRoots = async (): Promise<void> => {
  await Promise.all(
    [...ownedTemporaries.values()]
      .filter((record) => !record.removed && record.kind === "session-root")
      .map((record) => reapOwnedBuiltSessionRoot(record.path)),
  );
};

export const disposeFinishedOwnedBuiltSessionRoots =
  async (): Promise<void> => {
    const remaining = [...ownedTemporaries.values()].filter(
      (record) => !record.removed && record.kind === "session-root",
    );
    await removeRemaining(remaining, (record) =>
      removeOwnedBuiltSessionTemporary(record.path),
    );
  };

export const disposeFinishedOwnedBuiltSessionTemporaries =
  async (): Promise<void> => {
    await disposeFinishedOwnedBuiltSessionRoots();
    const remainingBinaries = [...ownedTemporaries.values()].filter(
      (record) => !record.removed && record.kind === "turn-test-binaries",
    );
    await removeRemaining(remainingBinaries, (record) =>
      disposeOwnedTurnTestBinaries(record.path),
    );
  };
