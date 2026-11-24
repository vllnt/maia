import type { NodeUpdateShowResult } from "@maiaos/sdk";
import { Effect, Exit, Schedule } from "effect";

import { attemptNode, type Connection, type PageRuntime } from "../connection";
import { type Put, store } from "../host";

import { classifyFailure, isUnreachable, type UpdateFailure } from "./failure";

/**
 * What the updater's page shows of the Node: nothing yet, a Node that does
 * not answer while the page retries (`restarting`), a failure to read, or
 * the state `node.update.show` gave.
 */
export type UpdatesView =
  | { readonly failure: UpdateFailure; readonly status: "failed" }
  | { readonly show: NodeUpdateShowResult; readonly status: "ready" }
  | { readonly status: "loading" }
  | { readonly status: "restarting" };

/** The followed view, as React subscribes to it with `useSyncExternalStore`. */
export type UpdatesResource = {
  readonly current: () => UpdatesView;
  /** Reads again now, without waiting for the next turn of the schedule. Does nothing while nobody follows. */
  readonly refresh: () => void;
  readonly subscribe: (listener: () => void) => () => void;
};

export const LOADING_VIEW: UpdatesView = { status: "loading" };
const RESTARTING: UpdatesView = { status: "restarting" };

/** How long the page waits after an answer before it reads the updater again. */
export const POLL_EVERY = "5 seconds";

/**
 * How a read rides out a Node that does not answer: a wait of one second that
 * doubles up to four, and no more than a minute in all. The front holds
 * a request for up to 30 seconds while the Node restarts, so the bound
 * outlasts one such hold.
 */
export const RESTART_SCHEDULE = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("4 seconds"),
]).pipe(Schedule.upTo({ duration: "1 minute" }));

/** One read of the updater, with its failure sorted by whether the Node answered. */
export const readUpdater: Effect.Effect<
  NodeUpdateShowResult,
  UpdateFailure,
  Connection
> = attemptNode((client, options) => client.showNodeUpdate(options)).pipe(
  Effect.mapError(classifyFailure),
);

/**
 * The view a failed try leaves while more tries follow: a Node that did not
 * answer shows as restarting, unless the bound already ran out and the page
 * shows the plain failure, which stays until the Node answers.
 */
const whileTrying = (held: UpdatesView): UpdatesView =>
  held.status === "failed" && held.failure.kind === "unreachable"
    ? held
    : RESTARTING;

/**
 * One pass: a read that retries on `RESTART_SCHEDULE` while the Node does not
 * answer, showing `restarting` meanwhile, then its answer folded into the
 * view. A refusal ends the retries at once: the Node is up and has said no.
 */
export const pass = (
  read: Effect.Effect<NodeUpdateShowResult, UpdateFailure, Connection>,
  put: Put<UpdatesView>,
): Effect.Effect<void, never, Connection> =>
  read.pipe(
    Effect.tapError((failure) =>
      isUnreachable(failure)
        ? Effect.sync(() => {
            put(whileTrying);
          })
        : Effect.void,
    ),
    Effect.retry({ schedule: RESTART_SCHEDULE, while: isUnreachable }),
    Effect.match({
      onFailure: (failure): UpdatesView => ({ failure, status: "failed" }),
      onSuccess: (show): UpdatesView => ({ show, status: "ready" }),
    }),
    Effect.flatMap((view) =>
      Effect.sync(() => {
        put(() => view);
      }),
    ),
  );

/**
 * The updater's state as a resource React subscribes to: it reads when the
 * first listener subscribes and every `POLL_EVERY` after each pass, because
 * the Node pushes no event for it, and stops when the last listener leaves.
 * A bug in the read shows as a Node that did not answer.
 */
export const makeUpdatesResource = (
  runtime: PageRuntime,
  read: Effect.Effect<
    NodeUpdateShowResult,
    UpdateFailure,
    Connection
  > = readUpdater,
): UpdatesResource => {
  let step: Effect.Effect<void, never, Connection> = Effect.void;
  const cell = store<UpdatesView>(LOADING_VIEW, (put) => {
    step = pass(read, put);
    return runtime.runCallback(
      Effect.repeat(step, Schedule.spaced(POLL_EVERY)),
      {
        onExit: (exit) => {
          if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit))
            put(() => ({ failure: { kind: "unreachable" }, status: "failed" }));
        },
      },
    );
  });
  return {
    current: cell.current,
    refresh: () => {
      if (cell.active()) runtime.runFork(step);
    },
    subscribe: cell.subscribe,
  };
};
