import type { ServerResponse } from "node:http";

import { Effect, SynchronizedRef } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { AdminMonitorPolicy, Listener, MonitorState } from "./model.js";

type HousekeepingAction = {
  readonly expired: readonly ServerResponse[];
  readonly release?: Effect.Effect<void, NodeRuntimeError>;
  readonly stop: boolean;
};

type HousekeepingContext = {
  readonly listener: Listener;
  readonly policy: AdminMonitorPolicy;
  readonly release: Effect.Effect<void, NodeRuntimeError>;
  readonly state: SynchronizedRef.SynchronizedRef<MonitorState>;
};

const expireBootstrap = (current: MonitorState, now: number): void => {
  if (current.bootstrap !== undefined && current.bootstrap.expiresAt <= now) {
    current.bootstrap.digest.fill(0);
    current.bootstrap = undefined;
  }
};

const expireSessions = (
  current: MonitorState,
  context: HousekeepingContext,
  now: number,
): readonly ServerResponse[] => {
  const expiredKeys = [...current.sessions.entries()]
    .filter(
      ([, session]) =>
        session.absoluteExpiresAt <= now ||
        session.lastUsedAt + context.policy.sessionIdleTtlMs <= now,
    )
    .map(([key]) => key);
  expiredKeys.forEach((key) => current.sessions.delete(key));
  const expired = new Set(expiredKeys);
  return [...context.listener.streams.entries()]
    .filter(([, key]) => expired.has(key))
    .map(([stream]) => stream);
};

const hasAuthority = (current: MonitorState, listener: Listener): boolean =>
  current.bootstrap !== undefined ||
  current.sessions.size > 0 ||
  current.activeRequests > 0 ||
  listener.streams.size > 0;

const decideIdleAction = (
  current: MonitorState,
  context: HousekeepingContext,
  observation: {
    readonly expired: readonly ServerResponse[];
    readonly now: number;
  },
): HousekeepingAction => {
  if (hasAuthority(current, context.listener)) {
    current.idleSince = undefined;
    return { expired: observation.expired, stop: false };
  }
  current.idleSince ??= observation.now;
  if (current.idleSince + context.policy.idleCloseMs > observation.now) {
    return { expired: observation.expired, stop: false };
  }
  current.listener = undefined;
  current.idleSince = undefined;
  return {
    expired: observation.expired,
    release: context.release,
    stop: true,
  };
};

const inspectState = (
  current: MonitorState,
  context: HousekeepingContext,
): HousekeepingAction => {
  if (current.listener !== context.listener || current.closed) {
    return { expired: [], stop: true };
  }
  const now = Date.now();
  expireBootstrap(current, now);
  const expired = expireSessions(current, context, now);
  return decideIdleAction(current, context, { expired, now });
};

const housekeepingTick = Effect.fn("AdminMonitor.housekeepingTick")(function* (
  context: HousekeepingContext,
) {
  yield* Effect.sleep(context.policy.housekeepingIntervalMs);
  const action = yield* SynchronizedRef.modifyEffect(context.state, (current) =>
    Effect.sync(() => [inspectState(current, context), current] as const),
  );
  action.expired.forEach((stream) => stream.end());
  if (action.release !== undefined) {
    yield* action.release.pipe(
      Effect.catch((error) =>
        Effect.logError(
          "maia.node.admin_monitor_idle_cleanup_failed",
          new Map<string, unknown>([["code", error.code]]),
        ),
      ),
    );
  }
  return !action.stop;
});

export const housekeep = (context: HousekeepingContext): Effect.Effect<void> =>
  housekeepingTick(context).pipe(
    Effect.repeat({ while: (active) => active }),
    Effect.asVoid,
  );
