import { useEffect, useState } from "react";

import type {
  RecordsApi,
  RecordsState,
  RecordsView,
} from "@maiaos/client-core/records";
import { Duration, Effect, type Scope } from "effect";

import { launchEffect, useHost } from "../host/index.js";

/** What a records hook builds its view from. Keep it stable between renders: a new source restarts the view. */
export type RecordsSource<TRecord> = {
  /** Runs after the first answer and after every timed reread, for what the list lacks. */
  readonly beside?: (view: RecordsView<TRecord>) => Effect.Effect<void>;
  /** Builds the view, which reports every state it reaches through `emit`. */
  readonly make: (
    emit: (state: RecordsState<TRecord>) => void,
  ) => Effect.Effect<RecordsView<TRecord>, never, RecordsApi | Scope.Scope>;
};

const LOADING: RecordsState<never> = { capability: "loading", generation: 0 };

/**
 * How often a list reads the Node again.
 * PENDING(#389): the Node serves the panel no observation stream yet, so no
 * change tells a list to read again, and every list reads on this timer until
 * the Node serves one.
 */
const POLL_EVERY = Duration.seconds(30);

/**
 * Runs `beside` once, then rereads the list every `POLL_EVERY` and runs
 * `beside` again. A timed reread is quiet: it sets no reload notice, which a
 * restarted Node or a lost place in the list alone earns.
 */
const poll = <TRecord>(
  view: RecordsView<TRecord>,
  beside: Effect.Effect<void>,
) =>
  Effect.andThen(
    beside,
    Effect.sleep(POLL_EVERY).pipe(
      Effect.andThen(view.reload()),
      Effect.andThen(beside),
      Effect.forever,
    ),
  );

/**
 * The program behind one records hook: it builds the view, loads it, and keeps
 * it current on the timer until interruption closes it.
 */
export const followRecords = <TRecord>(
  source: RecordsSource<TRecord>,
  emit: (state: RecordsState<TRecord>) => void,
) =>
  Effect.gen(function* () {
    const view = yield* source.make(emit);
    yield* view.load;
    yield* poll(view, source.beside?.(view) ?? Effect.void);
  }).pipe(Effect.scoped);

/**
 * The state of one client-core records view for as long as the component is
 * mounted. The view reads the Node and then reads it again on a timer;
 * unmounting interrupts the program and closes the view.
 */
export const useRecords = <TRecord>(
  source: RecordsSource<TRecord>,
): RecordsState<TRecord> => {
  const { reads } = useHost();
  const [state, setState] = useState<RecordsState<TRecord>>(LOADING);
  useEffect(
    () =>
      launchEffect(
        followRecords(source, setState).pipe(Effect.provide(reads.layer)),
      ),
    [reads, source],
  );
  return state;
};
