import { Effect, Layer } from "effect";

import { Connection, makeConnection } from "../../../../connection";
import type { Command } from "../../../../host";
import { fakePage, refused, type Sent } from "../../../../testing/fake-page";
import type { Fork } from "../../../control";

type Start = <TValue>(
  program: Effect.Effect<TValue, never, Connection>,
) => void;

/** A page command over `start`: a success tells `onDone`, and a refusal is the program's to tell. */
const commandOver = (start: Start): Command<unknown> => ({
  reset: () => {
    // The fake keeps no answer to forget.
  },
  run: (program, onDone) => {
    start(
      program.pipe(
        Effect.match({
          onFailure: () => {
            // A refusal is the program's to tell; the fake drops it.
          },
          onSuccess: (value) => {
            onDone?.(value);
          },
        }),
      ),
    );
  },
  state: { status: "idle" },
});

/** What a fake fork gives to stop it: a fake fork never stops. */
const unstoppable = () => {
  // Nothing to stop.
};

/** A fork over `start` that tells `onDone` each answer. */
const forkOver =
  (start: Start): Fork =>
  (program, onDone) => {
    start(
      program.pipe(
        Effect.map((value) => {
          onDone(value);
        }),
      ),
    );
    return unstoppable;
  };

/**
 * TEST SUPPORT. A page command that runs each program against a fake Node
 * whose fetch answers with `answer` (a refusal by default), and counts the
 * page's reads of the Node. `settled` waits for every run so far.
 */
export const runningCommand = (answer: (sent: Sent) => Response = refused) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  const runs: Promise<unknown>[] = [];
  let refreshes = 0;
  const start: Start = (program) => {
    runs.push(Effect.runPromise(program.pipe(Effect.provide(layer))));
  };
  return {
    command: commandOver(start),
    fork: forkOver(start),
    refresh: () => {
      refreshes += 1;
    },
    refreshes: () => refreshes,
    sent: page.sent,
    settled: () => Promise.all(runs),
  };
};
