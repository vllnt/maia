import { Effect, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";

import { sessionRuntimePolicy } from "./policy.js";

export type SessionRuntimeAdmission = {
  readonly admit: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly release: (sessionId: string) => Effect.Effect<void>;
};

export const makeSessionRuntimeAdmission = Effect.fn(
  "SessionRuntimeAdmission.make",
)(function* (): Effect.fn.Return<SessionRuntimeAdmission> {
  const mutex = yield* Semaphore.make(1);
  const active = new Set<string>();
  return {
    admit: (sessionId) =>
      mutex.withPermit(
        Effect.gen(function* () {
          if (active.has(sessionId)) return false;
          if (active.size >= sessionRuntimePolicy.maximumActiveSessions) {
            return yield* Effect.fail(
              makeNodeRuntimeError(
                "saturated",
                "The active session capacity is exhausted.",
                true,
              ),
            );
          }
          active.add(sessionId);
          return true;
        }),
      ),
    release: (sessionId) =>
      mutex.withPermit(
        Effect.sync(() => {
          active.delete(sessionId);
        }),
      ),
  };
});
