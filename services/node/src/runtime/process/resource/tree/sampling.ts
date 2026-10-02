import { Clock, Effect, Result, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import type {
  ProcessTerminationReason,
  ProcessTreeSnapshot,
  ResourceUnavailableReason,
} from "../contract/index.js";

import {
  releaseEntryWithRetry,
  retryUnknownCleanups,
  terminateEntries,
} from "./cleanup.js";
import {
  type ManagedEntry,
  type ManagerState,
  replaceTrackedMembers,
} from "./managed-tree.js";
import {
  matchesLaunchLeaderIdentity,
  readLinuxProcessIdentity,
} from "./process-identity.js";
import { type SampledProcessRow, sampleProcessGroups } from "./sampler.js";
import {
  appendSnapshot,
  makeUnavailableSnapshot,
  policyViolation,
  sampleEntry,
  type SampleObservation,
} from "./snapshot.js";
import { recordProcessOutcome, recordSamplerDuration } from "./telemetry.js";

const samplerFailure = (reason: ResourceUnavailableReason): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_cleanup_failed",
    `The process-resource sampler failed closed (${reason}).`,
  );

export type ProcessViolation = {
  readonly entry: ManagedEntry;
  readonly reason: ProcessTerminationReason;
};

type EntryIdentityObservation = {
  readonly entry: ManagedEntry;
  readonly reason?: ResourceUnavailableReason;
};

const verifyLeaderIdentity = Effect.fn(
  "ProcessResourceManager.verifyLeaderIdentity",
)(function* (entry: ManagedEntry): Effect.fn.Return<EntryIdentityObservation> {
  if (entry.leaderIdentity.state !== "available") {
    return { entry, reason: "platform_unsupported" };
  }
  const current = yield* Effect.result(
    readLinuxProcessIdentity(entry.processGroupId),
  );
  return current._tag === "Success" &&
    matchesLaunchLeaderIdentity(entry.leaderIdentity, current.success)
    ? { entry }
    : {
        entry,
        reason: current._tag === "Failure" ? current.failure : "process_churn",
      };
});

const verifyEntries = (
  entries: readonly ManagedEntry[],
): Effect.Effect<readonly EntryIdentityObservation[]> =>
  Effect.forEach(entries, verifyLeaderIdentity, { concurrency: 8 });

const observationReasons = (
  before: readonly EntryIdentityObservation[],
  after: readonly EntryIdentityObservation[],
): ReadonlyMap<string, ResourceUnavailableReason> =>
  [...before, ...after].reduce((reasons, observation) => {
    if (
      observation.reason !== undefined &&
      !reasons.has(observation.entry.treeId)
    ) {
      reasons.set(observation.entry.treeId, observation.reason);
    }
    return reasons;
  }, new Map<string, ResourceUnavailableReason>());

const observeActiveEntries = Effect.fn(
  "ProcessResourceManager.observeActiveEntries",
)(function* (active: readonly ManagedEntry[]) {
  const startedAtNanos = yield* Clock.monotonicTimeNanos;
  const before = yield* verifyEntries(active);
  const eligible = before
    .filter((observation) => observation.reason === undefined)
    .map((observation) => observation.entry);
  const sampled = yield* Effect.result(
    sampleProcessGroups(eligible.map((entry) => entry.processGroupId)),
  );
  const after = yield* verifyEntries(eligible);
  const observation = {
    currentTimeMillis: yield* Clock.currentTimeMillis,
    monotonicTimeNanos: yield* Clock.monotonicTimeNanos,
  } satisfies SampleObservation;
  yield* recordSamplerDuration(
    Number(observation.monotonicTimeNanos - startedAtNanos) / 1_000_000,
  );
  return {
    identityReasons: observationReasons(before, after),
    observation,
    sampled,
  };
});

type FailedSampleInput = {
  readonly active: readonly ManagedEntry[];
  readonly identityReasons: ReadonlyMap<string, ResourceUnavailableReason>;
  readonly observation: SampleObservation;
  readonly reason: ResourceUnavailableReason;
  readonly state: ManagerState;
};

const failClosedSample = Effect.fn("ProcessResourceManager.failClosedSample")(
  function* ({
    active,
    identityReasons,
    observation,
    reason,
    state,
  }: FailedSampleInput): Effect.fn.Return<void, NodeRuntimeError> {
    active.forEach((entry) => {
      appendSnapshot(
        entry,
        makeUnavailableSnapshot(
          entry,
          identityReasons.get(entry.treeId) ?? reason,
          observation,
        ),
      );
    });
    yield* recordProcessOutcome(`sampler_failed:${reason}`);
    const cleanup = yield* Effect.result(
      terminateEntries(state, active, "sampling_unavailable"),
    );
    return yield* Effect.fail(
      cleanup._tag === "Failure" ? cleanup.failure : samplerFailure(reason),
    );
  },
);

const requiredMetricUnavailable = (snapshot: ProcessTreeSnapshot): boolean =>
  snapshot.processCount.state === "unavailable" ||
  snapshot.rssBytes.state === "unavailable" ||
  snapshot.cpuTimeMilliseconds.state === "unavailable";

export const trackSampledMembers = (
  entry: ManagedEntry,
  rows: readonly SampledProcessRow[],
): boolean =>
  replaceTrackedMembers(
    entry,
    rows.flatMap((row) =>
      row.processGroupId === entry.processGroupId &&
      row.processIdentity !== undefined
        ? [row.processIdentity]
        : [],
    ),
  );

const unavailableViolation = (
  entry: ManagedEntry,
  reason: ResourceUnavailableReason,
  observation: SampleObservation,
): readonly ProcessViolation[] => {
  replaceTrackedMembers(entry, []);
  appendSnapshot(entry, makeUnavailableSnapshot(entry, reason, observation));
  return [{ entry, reason: "sampling_unavailable" }];
};

export const sampleViolation = (
  entry: ManagedEntry,
  rows: readonly SampledProcessRow[],
  observation: SampleObservation,
): readonly ProcessViolation[] => {
  if (!trackSampledMembers(entry, rows)) {
    return unavailableViolation(entry, "sampler_output_limit", observation);
  }
  const snapshot = sampleEntry(entry, rows, observation);
  appendSnapshot(entry, snapshot);
  const reason = requiredMetricUnavailable(snapshot)
    ? "sampling_unavailable"
    : policyViolation(entry, snapshot);
  return reason === undefined ? [] : [{ entry, reason }];
};

type SampleEntriesInput = {
  readonly active: readonly ManagedEntry[];
  readonly identityReasons: ReadonlyMap<string, ResourceUnavailableReason>;
  readonly observation: SampleObservation;
  readonly rows: readonly SampledProcessRow[];
};

export const sampleViolationsForEntries = ({
  active,
  identityReasons,
  observation,
  rows,
}: SampleEntriesInput): readonly ProcessViolation[] =>
  active.flatMap((entry) => {
    const identityFailure = identityReasons.get(entry.treeId);
    return identityFailure === undefined
      ? sampleViolation(entry, rows, observation)
      : unavailableViolation(entry, identityFailure, observation);
  });

const firstCleanupFailure = (
  results: readonly Result.Result<void, NodeRuntimeError>[],
): NodeRuntimeError | undefined => {
  const failure = results.find(Result.isFailure);
  return failure?.failure;
};

const terminateViolations = Effect.fn(
  "ProcessResourceManager.terminateViolations",
)(function* (
  state: ManagerState,
  violations: readonly ProcessViolation[],
): Effect.fn.Return<void, NodeRuntimeError> {
  const results = yield* Effect.forEach(
    violations,
    ({ entry, reason }) =>
      Effect.result(releaseEntryWithRetry(state, entry, reason)),
    { concurrency: 4 },
  );
  const failure = firstCleanupFailure(results);
  if (failure !== undefined) return yield* Effect.fail(failure);
});

const refreshEntriesEffect = Effect.fn("ProcessResourceManager.refresh")(
  function* (state: ManagerState): Effect.fn.Return<void, NodeRuntimeError> {
    yield* retryUnknownCleanups(state);
    const active = [...state.entries.values()].filter(
      (entry) => entry.latest.cleanup.state === "active",
    );
    if (active.length === 0) return;
    const { identityReasons, observation, sampled } =
      yield* observeActiveEntries(active);
    if (sampled._tag === "Failure") {
      return yield* failClosedSample({
        active,
        identityReasons,
        observation,
        reason: sampled.failure,
        state,
      });
    }
    const violations = sampleViolationsForEntries({
      active,
      identityReasons,
      observation,
      rows: sampled.success,
    });
    yield* terminateViolations(state, violations);
  },
);

const refreshEntries = (state: ManagerState) =>
  refreshEntriesEffect(state).pipe(
    Effect.withSpan("maia.node.process_resource.sample", {
      attributes: { activeTreeCount: state.entries.size },
    }),
  );

const requireSamplerAdmission = Effect.fn(
  "ProcessResourceManager.admitSampler",
)(function* (
  admission: Semaphore.Semaphore,
): Effect.fn.Return<void, NodeRuntimeError> {
  const admitted = yield* admission.takeIfAvailable(1);
  if (admitted) return;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The shared process-resource sampler is already running.",
      true,
    ),
  );
});

export const makeRefresh = (
  state: ManagerState,
  samplerAdmission: Semaphore.Semaphore,
) =>
  Effect.acquireUseRelease(
    requireSamplerAdmission(samplerAdmission),
    () => refreshEntries(state),
    () => samplerAdmission.release(1).pipe(Effect.asVoid),
  );

export const logSamplerFailure = (failure: NodeRuntimeError) =>
  Effect.logError(
    "maia.node.process_resource_sampler_failed",
    new Map<string, unknown>([["code", failure.code]]),
  );
