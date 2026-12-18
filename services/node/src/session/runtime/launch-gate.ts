import { Effect, Fiber } from "effect";

/**
 * Owns the launch work a Session does before its runtime registers it (the
 * repository check, the preparation), so a stop or an archive can cancel it
 * and wait for its end. Launches in flight die with the Node, so the gate
 * needs no storage.
 */
export type SessionLaunchGate = {
  /**
   * Takes the Session's launches in flight, asks `unwanted`, and when it
   * answers true interrupts them and waits for each to end. A stop commits
   * durably first, so a launch that registers later finds the Session no
   * longer wanted. A newer activation commits before it registers, so a
   * launch taken here while `unwanted` answers false keeps running. Answers
   * the count of launches still running that this cancel ended and no
   * earlier cancel had; one that ended by itself meanwhile does not count.
   */
  readonly cancel: <TError>(
    sessionId: string,
    unwanted: Effect.Effect<boolean, TError>,
  ) => Effect.Effect<number, TError>;
  /**
   * Runs `launch` as one of the Session's launches in flight. A cancelled
   * launch ends the run without a failure; any other outcome is the run's own.
   */
  readonly run: <TError>(
    sessionId: string,
    launch: Effect.Effect<unknown, TError>,
  ) => Effect.Effect<void, TError>;
};

type LaunchFiber = Fiber.Fiber<unknown, unknown>;

type Launches = Map<string, Set<LaunchFiber>>;

const cancelLaunches = <TError>(
  state: {
    readonly cancelled: WeakSet<LaunchFiber>;
    readonly launches: Launches;
  },
  sessionId: string,
  unwanted: Effect.Effect<boolean, TError>,
) =>
  Effect.suspend(() => {
    const fibers = [...(state.launches.get(sessionId) ?? [])];
    return unwanted.pipe(
      Effect.flatMap((cancel) => {
        if (!cancel) return Effect.succeed(0);
        const live = state.launches.get(sessionId);
        const ended = fibers.filter(
          (fiber) => live?.has(fiber) === true && !state.cancelled.has(fiber),
        );
        ended.forEach((fiber) => state.cancelled.add(fiber));
        return Fiber.interruptAll(fibers).pipe(Effect.as(ended.length));
      }),
    );
  });

/** The launches in flight by Session, and which of them a cancel ended. */
const makeRegistry = () => {
  const launches: Launches = new Map();
  const cancelled = new WeakSet<LaunchFiber>();
  return {
    cancel: <TError>(
      sessionId: string,
      unwanted: Effect.Effect<boolean, TError>,
    ) => cancelLaunches({ cancelled, launches }, sessionId, unwanted),
    enter: (sessionId: string, fiber: LaunchFiber) =>
      Effect.sync(() => {
        launches.set(
          sessionId,
          (launches.get(sessionId) ?? new Set()).add(fiber),
        );
      }),
    leave: (sessionId: string, fiber: LaunchFiber) =>
      Effect.sync(() => {
        const fibers = launches.get(sessionId);
        fibers?.delete(fiber);
        if (fibers?.size === 0) launches.delete(sessionId);
      }),
    wasCancelled: (fiber: LaunchFiber) => cancelled.has(fiber),
  };
};

export const makeSessionLaunchGate = (): SessionLaunchGate => {
  const registry = makeRegistry();
  return {
    cancel: registry.cancel,
    run: (sessionId, launch) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(restore(launch));
          yield* registry.enter(sessionId, fiber);
          const exit = yield* restore(Fiber.await(fiber)).pipe(
            Effect.ensuring(registry.leave(sessionId, fiber)),
          );
          if (exit._tag === "Failure" && registry.wasCancelled(fiber)) return;
          yield* exit;
        }),
      ),
  };
};
