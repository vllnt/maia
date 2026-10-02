import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  processResourcePolicy,
  type ProcessTerminationReason,
  type RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";
import type { GatedProcess } from "../launch/index.js";

import type { LinuxProcessIdentity } from "./linux-process-identity.js";
import {
  captureLaunchLeaderIdentity,
  type LaunchLeaderIdentity,
} from "./process-identity.js";
import { createInitialSnapshot, type SnapshotEntry } from "./snapshot.js";

export type AdmissionLease = {
  cleanupUnknown: boolean;
  released: boolean;
};

export type ManagedEntry = SnapshotEntry & {
  cleanupAttempts: number;
  cleanupCompleted: Deferred.Deferred<NodeRuntimeError | undefined>;
  cleanupReason?: ProcessTerminationReason;
  cleanupStarted: boolean;
  readonly leaderIdentity: LaunchLeaderIdentity;
  readonly permit: AdmissionLease;
  readonly trackedMembers: Map<number, LinuxProcessIdentity>;
};

export type ManagerState = {
  readonly admission: Semaphore.Semaphore;
  readonly entries: Map<string, ManagedEntry>;
};

type BuildEntryInput = {
  readonly currentTimeMillis: number;
  readonly gated: GatedProcess;
  readonly leaderIdentity: LaunchLeaderIdentity;
  readonly permit: AdmissionLease;
  readonly processGroupId: number;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly startedAtNanos: bigint;
};

const buildEntry = (input: BuildEntryInput): ManagedEntry => {
  const treeId = `process_${randomUUID().replaceAll("-", "")}`;
  const partial = {
    child: input.gated.child,
    cleanupAttempts: 0,
    cleanupCompleted: Deferred.makeUnsafe<NodeRuntimeError | undefined>(),
    cleanupStarted: false,
    leaderIdentity: input.leaderIdentity,
    permit: input.permit,
    processGroupId: input.processGroupId,
    recent: [],
    request: input.request,
    startedAtNanos: input.startedAtNanos,
    trackedMembers: new Map<number, LinuxProcessIdentity>(),
    treeId,
  };
  return {
    ...partial,
    latest: createInitialSnapshot(partial, {
      currentTimeMillis: input.currentTimeMillis,
      monotonicTimeNanos: input.startedAtNanos,
    }),
  };
};

const requireProcessGroupId = (
  gated: GatedProcess,
): Effect.Effect<number, NodeRuntimeError> =>
  gated.child.pid === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The managed process did not start.",
        ),
      )
    : Effect.succeed(gated.child.pid);

const trackLaunchLeader = (entry: ManagedEntry): void => {
  if (entry.leaderIdentity.state === "available") {
    entry.trackedMembers.set(entry.processGroupId, entry.leaderIdentity.value);
  }
};

/** Replaces stale identities atomically and never retains more than the cap. */
export const replaceTrackedMembers = (
  entry: ManagedEntry,
  identities: readonly LinuxProcessIdentity[],
): boolean => {
  const replacement = identities.reduce((tracked, identity) => {
    if (identity.processGroupId === entry.processGroupId) {
      tracked.set(identity.processId, identity);
    }
    return tracked;
  }, new Map<number, LinuxProcessIdentity>());
  if (entry.leaderIdentity.state === "available") {
    replacement.set(entry.processGroupId, entry.leaderIdentity.value);
  }
  if (replacement.size > processResourcePolicy.maximumTrackedMembersPerTree) {
    entry.trackedMembers.clear();
    trackLaunchLeader(entry);
    return false;
  }
  entry.trackedMembers.clear();
  replacement.forEach((identity, processId) => {
    entry.trackedMembers.set(processId, identity);
  });
  return true;
};

export const createManagedEntry = Effect.fn(
  "ProcessResourceManager.createManagedEntry",
)(function* (
  gated: GatedProcess,
  permit: AdmissionLease,
  request: RegisteredProcessResourceLaunchRequest,
): Effect.fn.Return<ManagedEntry, NodeRuntimeError> {
  const processGroupId = yield* requireProcessGroupId(gated);
  const leaderIdentity = yield* captureLaunchLeaderIdentity(
    processGroupId,
    processGroupId,
  );
  const currentTimeMillis = yield* Clock.currentTimeMillis;
  const startedAtNanos = yield* Clock.monotonicTimeNanos;
  const entry = buildEntry({
    currentTimeMillis,
    gated,
    leaderIdentity,
    permit,
    processGroupId,
    request,
    startedAtNanos,
  });
  trackLaunchLeader(entry);
  entry.recent.push(entry.latest);
  return entry;
});
