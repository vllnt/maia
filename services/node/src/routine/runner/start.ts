import { Effect } from "effect";

import {
  makeRoutineLauncher,
  makeRoutineStopper,
  type RoutineLauncherInput,
} from "./launcher.js";
import {
  makeRoutineScheduler,
  type RoutineSchedulerInput,
} from "./scheduler.js";

/**
 * Runs the scheduler for the life of the caller's scope. It fires due routines
 * through the Node's own request executor, so holds and guards apply to a
 * scheduled Session as they do to one a person starts, and it stops each
 * Session once its work has settled so the Session gives its slot back.
 */
export const startRoutineScheduler = Effect.fn("Routine.startScheduler")(
  function* (
    input: Pick<
      RoutineLauncherInput,
      "attachSession" | "execute" | "judgeFire"
    > &
      Pick<RoutineSchedulerInput, "store" | "tickMilliseconds">,
  ) {
    const { attachSession, execute, judgeFire, store, tickMilliseconds } =
      input;
    const scheduler = yield* makeRoutineScheduler({
      launch: makeRoutineLauncher({ attachSession, execute, judgeFire }),
      stop: makeRoutineStopper({ execute }),
      store,
      ...(tickMilliseconds === undefined ? {} : { tickMilliseconds }),
    });
    yield* Effect.forkScoped(scheduler.run);
  },
);
