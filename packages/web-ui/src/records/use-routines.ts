import {
  makeRoutinesView,
  type RecordsView,
  type RoutineRecord,
  type RoutinesState,
} from "@maiaos/client-core/records";
import { Duration, Effect, Schedule } from "effect";

import { type RecordsSource, useRecords } from "./use-records.js";

/** The Routines whose history loads, from the top of the list; the others say so. */
const HISTORY_ROUTINES = 50;
const FIRST_READ_POLL = Duration.millis(100);

/**
 * Calls `routine.show` for the first Routines of the list once the list has
 * loaded. The list carries no fire history, and the Node reports no committed
 * change when a Routine fires, so the hook runs this after every timed reread.
 */
export const history = (view: RecordsView<RoutineRecord>) =>
  view.read.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(FIRST_READ_POLL),
      until: ({ capability }) => capability !== "loading",
    }),
    Effect.flatMap((state) =>
      state.capability === "available"
        ? view.reread(
            state.records
              .slice(0, HISTORY_ROUTINES)
              .map(({ routine }) => routine.id),
          )
        : Effect.void,
    ),
    Effect.asVoid,
  );

/** The Routines list and its history, as the hook reads them. */
export const routinesSource: RecordsSource<RoutineRecord> = {
  beside: history,
  make: (emit) => makeRoutinesView({}, emit),
};

/** The live Routines of the Node, with the latest fires of the first ones. */
export const useRoutines = (): RoutinesState => useRecords(routinesSource);
