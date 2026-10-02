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
};

export type SessionRuntimeAdmissionOptions = {
  /**
   * Runs after a runtime gives back its slot, once its activation scope,
   * including process-tree termination, has closed. It must not fail.
   */
  readonly afterRelease?: (sessionId: string) => Effect.Effect<void>;
};

const admitInto = (
  active: Set<string>,
  sessionId: string,
): Effect.Effect<boolean, NodeRuntimeError> => {
  if (active.has(sessionId)) return Effect.succeed(false);
  if (active.size >= sessionRuntimePolicy.maximumActiveSessions)
    return Effect.fail(
      makeNodeRuntimeError(
        "saturated",
        "The active session capacity is exhausted.",
        true,
      ),
    );
  active.add(sessionId);
  return Effect.succeed(true);
};

export const makeSessionRuntimeAdmission = Effect.fn(
  "SessionRuntimeAdmission.make",
)(function* (
  options: SessionRuntimeAdmissionOptions = {},
): Effect.fn.Return<SessionRuntimeAdmission> {
  const mutex = yield* Semaphore.make(1);
  const active = new Set<string>();
  const afterRelease = options.afterRelease ?? (() => Effect.void);
  return {
    activeSessions: mutex.withPermit(Effect.sync(() => new Set(active))),
    admit: (sessionId) =>
      mutex.withPermit(Effect.suspend(() => admitInto(active, sessionId))),
    release: (sessionId) =>
      mutex
        .withPermit(
          Effect.sync(() => {
            active.delete(sessionId);
          }),
        )
        .pipe(Effect.andThen(afterRelease(sessionId))),
  };
});
