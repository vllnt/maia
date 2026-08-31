import { Clock, Deferred, Effect, Result, type Semaphore } from "effect";

import { makeNodeRuntimeError, type NodeRuntimeError } from "../../errors.js";

import type { ProcessTerminationReason } from "./contract.js";
import type {
  AdmissionLease,
  ManagedEntry,
  ManagerState,
} from "./managed-tree.js";
import { processResourcePolicy } from "./policy.js";
import {
  appendSnapshot,
  makeCleanupSnapshot,
  type SampleObservation,
} from "./snapshot.js";
import { recordActiveTrees, recordProcessOutcome } from "./telemetry.js";

export const requireAdmission = Effect.fn("ProcessResourceManager.admit")(
  function* (
    admission: Semaphore.Semaphore,
  ): Effect.fn.Return<AdmissionLease, NodeRuntimeError> {
    const admitted = yield* admission.takeIfAvailable(1);
    if (admitted) return { cleanupUnknown: false, released: false };
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The managed process capacity is exhausted.",
        true,
      ),
    );
  },
);

export const releaseAdmission = Effect.fn(
  "ProcessResourceManager.releaseAdmission",
)(function* (admission: Semaphore.Semaphore, lease: AdmissionLease) {
  if (lease.released || lease.cleanupUnknown) return;
  lease.released = true;
  yield* admission.release(1);
});

const cleanupFailure = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("resource_cleanup_failed", message);

const childExited = (entry: ManagedEntry): boolean =>
  entry.child.exitCode !== null || entry.child.signalCode !== null;

const closeChildPipes = (entry: ManagedEntry): void => {
  entry.child.stdio.forEach((stream) => {
    stream?.destroy();
  });
};

const awaitChildExit = (entry: ManagedEntry): Effect.Effect<void> =>
  Effect.callback((resume) => {
    const { child } = entry;
    if (childExited(entry)) {
      closeChildPipes(entry);
      resume(Effect.void);
      return;
    }
    const onExit = (): void => {
      child.off("exit", onExit);
      closeChildPipes(entry);
      resume(Effect.void);
    };
    child.once("exit", onExit);
    return Effect.sync(() => {
      child.off("exit", onExit);
    });
  });

class BoundedExitObserver {
  readonly #timer: NodeJS.Timeout;
  #settled = false;

  constructor(
    private readonly entry: ManagedEntry,
    private readonly resume: (
      effect: Effect.Effect<void, NodeRuntimeError>,
    ) => void,
  ) {
    this.#timer = setTimeout(
      this.onDeadline,
      processResourcePolicy.cleanupDeadlineMilliseconds,
    );
  }

  readonly onDeadline = (): void => {
    this.finish(
      Effect.fail(
        cleanupFailure(
          "The managed process leader did not exit before its cleanup deadline.",
        ),
      ),
    );
  };

  readonly onExit = (): void => {
    this.finish(Effect.void);
  };

  finish(effect: Effect.Effect<void, NodeRuntimeError>): void {
    if (this.#settled) return;
    this.#settled = true;
    clearTimeout(this.#timer);
    this.entry.child.off("exit", this.onExit);
    closeChildPipes(this.entry);
    this.resume(effect);
  }

  register(): void {
    if (childExited(this.entry)) this.finish(Effect.void);
    else this.entry.child.once("exit", this.onExit);
  }

  unregister(): void {
    if (this.#settled) return;
    this.#settled = true;
    clearTimeout(this.#timer);
    this.entry.child.off("exit", this.onExit);
    closeChildPipes(this.entry);
  }
}

/** Owns its deadline without racing an uninterruptible waiter. */
const awaitChildExitBounded = (
  entry: ManagedEntry,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const observer = new BoundedExitObserver(entry, resume);
    observer.register();
    return Effect.sync(() => {
      observer.unregister();
    });
  });

const performCleanup = Effect.fn("ProcessResourceManager.performCleanup")(
  function* (entry: ManagedEntry): Effect.fn.Return<void, NodeRuntimeError> {
    yield* Effect.sync(() => {
      entry.cleanupAttempts += 1;
      closeChildPipes(entry);
    });
    yield* awaitChildExitBounded(entry);
    // Reaping a leader does not prove that a numeric process group still names
    // the same owned tree. Without pidfd/helper-backed signalling, fail closed
    // instead of sending SIGKILL/SIGCONT to a reusable PID or PGID.
    return yield* Effect.fail(
      cleanupFailure("Identity-bound managed process cleanup is unavailable."),
    );
  },
);

const awaitCleanupOutcome = (
  completion: Deferred.Deferred<NodeRuntimeError | undefined>,
): Effect.Effect<void, NodeRuntimeError> =>
  Deferred.await(completion).pipe(
    Effect.flatMap((failure) =>
      failure === undefined ? Effect.void : Effect.fail(failure),
    ),
  );

const snapshotCleanupState = Effect.fn(
  "ProcessResourceManager.snapshotCleanupState",
)(function* (entry: ManagedEntry, cleanup: ManagedEntry["latest"]["cleanup"]) {
  const observation = {
    currentTimeMillis: yield* Clock.currentTimeMillis,
    monotonicTimeNanos: yield* Clock.monotonicTimeNanos,
  } satisfies SampleObservation;
  appendSnapshot(entry, makeCleanupSnapshot(entry, cleanup, observation));
});

const recordTerminatedEntry = Effect.fn(
  "ProcessResourceManager.recordTerminated",
)(function* (
  state: ManagerState,
  entry: ManagedEntry,
  reason: ProcessTerminationReason,
) {
  state.entries.delete(entry.treeId);
  entry.permit.cleanupUnknown = false;
  yield* releaseAdmission(state.admission, entry.permit);
  yield* snapshotCleanupState(entry, { reason, state: "terminated" });
  yield* recordActiveTrees(state.entries.size);
  yield* recordProcessOutcome(`terminated:${reason}`);
});

const recordUnknownCleanup = Effect.fn(
  "ProcessResourceManager.recordUnknownCleanup",
)(function* (entry: ManagedEntry, reason: ProcessTerminationReason) {
  entry.permit.cleanupUnknown = true;
  yield* snapshotCleanupState(entry, { reason, state: "cleanup_unknown" });
  yield* recordProcessOutcome("cleanup_unknown");
  yield* Effect.logError(
    "maia.node.process_resource_cleanup_unknown",
    new Map<string, unknown>([
      ["ownerKind", entry.request.owner.kind],
      ["reason", reason],
      ["treeId", entry.treeId],
    ]),
  );
});

type CleanupClaim = {
  readonly completion: Deferred.Deferred<NodeRuntimeError | undefined>;
  readonly ownsCleanup: boolean;
  readonly reason: ProcessTerminationReason;
};

const claimCleanup = (
  entry: ManagedEntry,
  reason: ProcessTerminationReason,
): CleanupClaim => {
  const claim = {
    completion: entry.cleanupCompleted,
    ownsCleanup: !entry.cleanupStarted,
    reason: entry.cleanupReason ?? reason,
  };
  if (claim.ownsCleanup) {
    entry.cleanupStarted = true;
    entry.cleanupReason = claim.reason;
  }
  return claim;
};

const prepareCleanupRetry = Effect.fn(
  "ProcessResourceManager.prepareCleanupRetry",
)(function* (entry: ManagedEntry) {
  const nextCompletion = yield* Deferred.make<NodeRuntimeError | undefined>();
  entry.cleanupCompleted = nextCompletion;
  entry.cleanupStarted = false;
});

const releaseEntryEffect = Effect.fn("ProcessResourceManager.release")(
  function* (
    state: ManagerState,
    entry: ManagedEntry,
    reason: ProcessTerminationReason,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const claim = yield* Effect.sync(() => claimCleanup(entry, reason));
    if (!claim.ownsCleanup) {
      return yield* awaitCleanupOutcome(claim.completion);
    }
    yield* snapshotCleanupState(entry, {
      reason: claim.reason,
      state: "terminating",
    });
    const result = yield* Effect.result(performCleanup(entry));
    const failure = result._tag === "Failure" ? result.failure : undefined;
    yield* failure === undefined
      ? recordTerminatedEntry(state, entry, claim.reason)
      : recordUnknownCleanup(entry, claim.reason);
    if (
      failure !== undefined &&
      entry.cleanupAttempts < processResourcePolicy.maximumCleanupAttempts
    ) {
      yield* prepareCleanupRetry(entry);
    }
    yield* Deferred.succeed(claim.completion, failure);
    if (failure !== undefined) return yield* Effect.fail(failure);
  },
);

const releaseEntry = (
  state: ManagerState,
  entry: ManagedEntry,
  reason: ProcessTerminationReason,
) =>
  // The callback-owned deadline above guarantees this uninterruptible state
  // transition completes even when the child never emits an exit event.
  Effect.uninterruptible(releaseEntryEffect(state, entry, reason));

export const releaseEntryWithRetry = Effect.fn(
  "ProcessResourceManager.releaseWithRetry",
)(function* (
  state: ManagerState,
  entry: ManagedEntry,
  reason: ProcessTerminationReason,
): Effect.fn.Return<void, NodeRuntimeError> {
  const first = yield* Effect.result(releaseEntry(state, entry, reason));
  if (first._tag === "Success") return;
  return yield* releaseEntry(state, entry, reason);
});

const logCleanupFailure = (entry: ManagedEntry, failure: NodeRuntimeError) =>
  Effect.logError(
    "maia.node.process_resource_cleanup_failed",
    new Map<string, unknown>([
      ["code", failure.code],
      ["ownerKind", entry.request.owner.kind],
      ["treeId", entry.treeId],
    ]),
  );

export const releaseAsFinalizer = (
  state: ManagerState,
  entry: ManagedEntry,
  reason: ProcessTerminationReason,
) =>
  releaseEntryWithRetry(state, entry, reason).pipe(
    Effect.tapError((error) => logCleanupFailure(entry, error)),
    Effect.orDie,
  );

export const watchEntry = (
  state: ManagerState,
  entry: ManagedEntry,
): Effect.Effect<void> =>
  awaitChildExit(entry).pipe(
    Effect.andThen(releaseAsFinalizer(state, entry, "leader_exited")),
  );

const firstCleanupFailure = (
  results: readonly Result.Result<void, NodeRuntimeError>[],
): NodeRuntimeError | undefined => {
  const failure = results.find(Result.isFailure);
  return failure?.failure;
};

export const terminateEntries = Effect.fn(
  "ProcessResourceManager.terminateEntries",
)(function* (
  state: ManagerState,
  entries: readonly ManagedEntry[],
  reason: ProcessTerminationReason,
): Effect.fn.Return<void, NodeRuntimeError> {
  const results = yield* Effect.forEach(
    entries,
    (entry) => Effect.result(releaseEntryWithRetry(state, entry, reason)),
    { concurrency: 4 },
  );
  const failure = firstCleanupFailure(results);
  if (failure !== undefined) return yield* Effect.fail(failure);
});

export const retryUnknownCleanups = (state: ManagerState) =>
  Effect.forEach(
    [...state.entries.values()].filter(
      (entry) =>
        entry.latest.cleanup.state === "cleanup_unknown" &&
        entry.cleanupAttempts < processResourcePolicy.maximumCleanupAttempts,
    ),
    (entry) =>
      Effect.result(
        releaseEntryWithRetry(
          state,
          entry,
          entry.cleanupReason ?? "sampling_unavailable",
        ),
      ),
    { concurrency: 4, discard: true },
  );

export const terminateManagerEntries = (state: ManagerState) =>
  terminateEntries(
    state,
    [...state.entries.values()],
    "manager_scope_closed",
  ).pipe(
    Effect.tapError((error) =>
      Effect.logFatal(
        "maia.node.process_resource_manager_cleanup_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
    Effect.orDie,
  );
