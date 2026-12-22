import type { ChildProcess } from "node:child_process";
import { lstatSync } from "node:fs";
import { rm } from "node:fs/promises";

import { rootIdentityMatches } from "./built-session-execution-record.js";
import {
  assertIdle,
  type BuiltSessionTemporaryKind,
  childrenFor,
  classifyPath,
  hasClassifiedKind,
  isNodeErrorCode,
  liveTrackedChildren,
  liveTrackedPids,
  lookupOwned,
  lookupOwnedDirectOrResolved,
  ownedTemporaries,
  type OwnedTemporaryRecord,
  refuse,
  resolveOwnedRecord,
  resolveOwnedRecordSync,
} from "./built-session-temporary-ownership.js";
export {
  type BuiltSessionTemporaryKind,
  BuiltSessionTemporaryLifecycleFailure,
  type BuiltSessionTemporaryLifecycleReason,
  createOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRuntime,
  createOwnedTurnTestBinariesDirectory,
  isBuiltSessionTemporaryName,
} from "./built-session-temporary-ownership.js";

export const listBuiltSessionTemporaryOccupants = (
  path: string,
): readonly number[] => {
  const record = resolveOwnedRecordSync(path);
  if (record === undefined || record.removed) return [];
  return liveTrackedPids(record.path).toSorted((left, right) => left - right);
};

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
