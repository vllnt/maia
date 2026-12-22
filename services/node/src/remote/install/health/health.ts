import { Clock, Context, Effect } from "effect";

import { awaitNodeReady } from "./readiness.js";
import { awaitSessionsBack, readSessionStates } from "./sessions.js";

/** Milliseconds `effect` took, with its value. */
export const timed = <TValue, TError, TContext>(
  effect: Effect.Effect<TValue, TError, TContext>,
): Effect.Effect<readonly [TValue, number], TError, TContext> =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const value = yield* effect;
    const finished = yield* Clock.currentTimeMillis;
    return [value, finished - started] as const;
  });

/**
 * How an update judges the Node it started: ready, and its Sessions back.
 * The defaults ask the real Node over its bridge; a test replaces them to
 * decide, from the files the update wrote, which release is healthy.
 */
export class NodeHealth extends Context.Reference<{
  readonly awaitReady: typeof awaitNodeReady;
  readonly awaitSessions: typeof awaitSessionsBack;
  readonly listSessions: typeof readSessionStates;
}>("@maiaos/node/remote/NodeHealth", {
  defaultValue: () => ({
    awaitReady: awaitNodeReady,
    awaitSessions: awaitSessionsBack,
    listSessions: readSessionStates,
  }),
}) {}
