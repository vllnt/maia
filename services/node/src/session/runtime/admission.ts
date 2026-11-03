import { Effect, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { sessionRuntimePolicy } from "./policy.js";

export type SessionRuntimeAdmission = {
  /** Sessions holding a runtime slot now: their activation scope is still open. */
  readonly activeSessions: Effect.Effect<ReadonlySet<string>>;
  readonly admit: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly release: (sessionId: string) => Effect.Effect<void>;
  /**
   * True from the first step of the Node's stop. A runtime that ends then did
   * not fail, so its Session stays recoverable.
   */
  readonly stopping: Effect.Effect<boolean>;
};

export type SessionRuntimeAdmissionOptions = {
  /**
   * Runs after a runtime gives back its slot, once its activation scope,
   * including process-tree termination, has closed. It must not fail.
   */
  readonly afterRelease?: (sessionId: string) => Effect.Effect<void>;
  readonly maximumActiveSessions?: number;
  /** Exact persisted activations accepted before this startup, restored once. */
  readonly previouslyAdmittedSessions?: ReadonlySet<string>;
  /** Reads the Node's stop request; absent, the Node never stops. */
  readonly stopping?: Effect.Effect<boolean>;
};

type AdmissionState = {
  readonly active: Set<string>;
  readonly maximumActiveSessions: number;
  readonly previouslyAdmitted: Set<string>;
};

const admitInto = (
  { active, maximumActiveSessions, previouslyAdmitted }: AdmissionState,
  sessionId: string,
): Effect.Effect<boolean, NodeRuntimeError> => {
  if (active.has(sessionId)) return Effect.succeed(false);
  if (
    active.size >= sessionRuntimePolicy.maximumSupportedActiveSessions ||
    (active.size >= maximumActiveSessions && !previouslyAdmitted.has(sessionId))
  )
    return Effect.fail(
      makeNodeRuntimeError(
        "saturated",
        "The active session capacity is exhausted.",
        true,
      ),
    );
  previouslyAdmitted.delete(sessionId);
  active.add(sessionId);
  return Effect.succeed(true);
};

export const makeSessionRuntimeAdmission = Effect.fn(
  "SessionRuntimeAdmission.make",
)(function* (
  options: SessionRuntimeAdmissionOptions = {},
): Effect.fn.Return<SessionRuntimeAdmission> {
  const mutex = yield* Semaphore.make(1);
  const state: AdmissionState = {
    active: new Set(),
    maximumActiveSessions:
      options.maximumActiveSessions ??
      sessionRuntimePolicy.maximumActiveSessions,
    previouslyAdmitted: new Set(options.previouslyAdmittedSessions),
  };
  const afterRelease = options.afterRelease ?? (() => Effect.void);
  return {
    activeSessions: mutex.withPermit(Effect.sync(() => new Set(state.active))),
    admit: (sessionId) =>
      mutex.withPermit(Effect.suspend(() => admitInto(state, sessionId))),
    release: (sessionId) =>
      mutex
        .withPermit(
          Effect.sync(() => {
            state.previouslyAdmitted.delete(sessionId);
            state.active.delete(sessionId);
          }),
        )
        .pipe(Effect.andThen(afterRelease(sessionId))),
    stopping: options.stopping ?? Effect.succeed(false),
  };
});

type PersistedActivations = {
  readonly listSessionActivations: (
    status: "queued" | "ready" | "recovering",
    limit: number,
  ) => Effect.Effect<
    readonly { readonly sessionId: string }[],
    NodeRuntimeError
  >;
};

/** Sessions persisted as admitted, so a lowered cap never blocks their recovery. */
export const readPreviouslyAdmittedSessions = Effect.fn(
  "SessionRuntime.previouslyAdmittedSessions",
)(function* (database: PersistedActivations) {
  const persisted = yield* Effect.forEach(
    ["queued", "ready", "recovering"] as const,
    (status) =>
      database.listSessionActivations(
        status,
        sessionRuntimePolicy.maximumSupportedActiveSessions + 1,
      ),
  );
  const previouslyAdmittedSessions = new Set(
    persisted.flatMap((rows) => rows.map(({ sessionId }) => sessionId)),
  );
  if (
    previouslyAdmittedSessions.size >
    sessionRuntimePolicy.maximumSupportedActiveSessions
  )
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted Session capacity exceeds 64.",
      ),
    );
  return previouslyAdmittedSessions;
});
