import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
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

export type OwnedTemporaryRecord = {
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

export const ownedTemporaries = new Map<string, OwnedTemporaryRecord>();

const liveChildren = new Map<string, Set<ChildProcess>>();

export const isNodeErrorCode = (error: unknown, code: string): boolean =>
  Predicate.isObject(error) && error.code === code;

export const refuse = (
  path: string,
  reason: BuiltSessionTemporaryLifecycleReason,
  message: string,
): never => {
  throw new BuiltSessionTemporaryLifecycleFailure({ message, path, reason });
};

export const hasClassifiedKind = (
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

export const classifyPath = async (
  path: string,
): Promise<ClassifiedTemporaryPath> => {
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

export const lookupOwned = (path: string): OwnedTemporaryRecord | undefined =>
  ownedTemporaries.get(path);

export const resolveOwnedRecordSync = (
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

export const resolveOwnedRecord = async (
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

export const childrenFor = (path: string): Set<ChildProcess> => {
  const existing = liveChildren.get(path);
  if (existing !== undefined) return existing;
  const created = new Set<ChildProcess>();
  liveChildren.set(path, created);
  return created;
};

export const liveTrackedChildren = (path: string): readonly ChildProcess[] => {
  const tracked = liveChildren.get(path);
  if (tracked === undefined) return [];
  return [...tracked].filter(
    (child) => child.exitCode === null && child.signalCode === null,
  );
};

export const liveTrackedPids = (path: string): readonly number[] =>
  liveTrackedChildren(path).flatMap((child) =>
    child.pid === undefined ? [] : [child.pid],
  );

export const assertIdle = (record: OwnedTemporaryRecord): void => {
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

export const lookupOwnedDirectOrResolved = async (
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
