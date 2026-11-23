import type {
  RecordsApi,
  RecordsState,
  RecordsView,
} from "@maiaos/client-core/records";
import { Effect, Queue, type Scope } from "effect";

import type { HostReads } from "../host/index.js";

/**
 * Builds a records view over the host's reads, loads it once and returns the
 * first state that is not `loading`, as the screen's hook would show it.
 */
export const settledState = <TRecord>(
  reads: HostReads,
  make: (
    emit: (state: RecordsState<TRecord>) => void,
  ) => Effect.Effect<RecordsView<TRecord>, never, RecordsApi | Scope.Scope>,
): Promise<RecordsState<TRecord>> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const states = yield* Queue.unbounded<RecordsState<TRecord>>();
      const view = yield* make((state) => {
        Queue.offerUnsafe(states, state);
      });
      yield* view.load;
      return yield* Effect.repeat(Queue.take(states), {
        until: (state) =>
          state.capability !== "loading" &&
          !(state.capability === "available" && state.refreshing),
      });
    }).pipe(Effect.scoped, Effect.provide(reads.layer)),
  );
