import { Clock, Effect } from "effect";

import type { ServiceRuntime } from "./contracts.js";

export const SCREEN_IDLE_EVICT_MS = 300_000;

export const teardownRuntime = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.uninterruptible(
    Effect.suspend(() => {
      const handle = runtime.active;
      runtime.active = undefined;
      runtime.synced.clear();
      return handle === undefined ? Effect.void : handle.close;
    }),
  );

const evictExpired = (runtime: ServiceRuntime, ids: readonly string[]) =>
  Effect.reduce(
    ids,
    () => true,
    (ok, id) => {
      if (!ok || runtime.active === undefined) return Effect.succeed(false);
      runtime.synced.delete(id);
      return Effect.result(runtime.active.send({ id, op: "evict" })).pipe(
        Effect.flatMap((result) =>
          result._tag === "Failure"
            ? teardownRuntime(runtime).pipe(Effect.as(false))
            : Effect.succeed(true),
        ),
      );
    },
  );

const sweepIdleOnce = (
  runtime: ServiceRuntime,
): Effect.Effect<number | undefined> =>
  runtime.mutex.withPermit(
    Effect.gen(function* () {
      if (runtime.active === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const expired = [...runtime.synced.entries()]
        .filter(([, entry]) => now - entry.lastAccessMs >= SCREEN_IDLE_EVICT_MS)
        .map(([id]) => id);
      if (!(yield* evictExpired(runtime, expired))) return;
      if (runtime.synced.size === 0) {
        yield* teardownRuntime(runtime);
        return;
      }
      const earliest = Math.min(
        ...[...runtime.synced.values()].map((entry) => entry.lastAccessMs),
      );
      return Math.max(1, earliest + SCREEN_IDLE_EVICT_MS - now);
    }),
  );

const sweepLoop = (
  runtime: ServiceRuntime,
  delayMs: number,
): Effect.Effect<void> =>
  Effect.sleep(delayMs).pipe(
    Effect.andThen(sweepIdleOnce(runtime)),
    Effect.flatMap((next) =>
      next === undefined ? Effect.void : sweepLoop(runtime, next),
    ),
  );

export const startSweeper = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (runtime.sweeperRunning) return Effect.void;
    runtime.sweeperRunning = true;
    return sweepLoop(runtime, SCREEN_IDLE_EVICT_MS).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          runtime.sweeperRunning = false;
        }),
      ),
      Effect.forkIn(runtime.scope),
      Effect.asVoid,
    );
  });
