import type { NodeChange } from "@maiaos/sdk";
import { Context, Duration, Effect, Layer, Schedule, Stream } from "effect";

import { PresentationError } from "./service/index.js";
import type { SessionListState, SessionListView } from "./session-view.js";

export type NodeChangesService = {
  /**
   * Change signals of one Node instance, as the SDK's `NodeChange`. When the
   * stream ends or fails, watchers resubscribe and reconcile.
   */
  readonly watch: (
    instanceId: string,
  ) => Stream.Stream<NodeChange, PresentationError>;
};

export class NodeChanges extends Context.Service<
  NodeChanges,
  NodeChangesService
>()("@maiaos/client-core/NodeChanges") {}

/** Platforms without an admitted observation transport never invent changes. */
export const unavailableNodeChangesLayer = Layer.succeed(NodeChanges, {
  watch: () => Stream.empty,
});

/**
 * For a Node without an observation stream (a remote Node over the SSH
 * bridge), the cockpit reloads its snapshot every `every`.
 */
export const pollingNodeChangesLayer = (every: Duration.Input) =>
  Layer.succeed(NodeChanges, {
    watch: () =>
      Stream.tick(every).pipe(
        Stream.map((): NodeChange => ({ kind: "resync" })),
      ),
  });

const SESSION_AGGREGATE_TYPE = "session";
const RESUBSCRIBE_AFTER = Duration.seconds(2);
const ACTIVE_REFRESH_EVERY = Duration.seconds(2);
const COALESCE_WITHIN = Duration.millis(150);

const touchesSessions = (change: NodeChange): boolean =>
  change.kind === "resync" ||
  change.aggregateTypes.includes(SESSION_AGGREGATE_TYPE);

/** A running turn keeps producing activity that no committed event reports. */
export const hasRunningTurn = (state: SessionListState): boolean =>
  state.page?.observations.items.some((item) => item.runtime?.turn) ?? false;

/**
 * The Node instance the list names. A list in error loads once more, and the
 * attempt fails while the Node still does not answer, so the caller's retry
 * sets the pace of a down Node.
 */
const nodeInstance = (view: SessionListView) =>
  Effect.gen(function* () {
    if ((yield* view.read).status === "error") yield* view.load();
    const state = yield* view.read.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(Duration.millis(200)),
        until: ({ page, status }) => page !== undefined || status === "error",
      }),
    );
    if (state.page === undefined)
      return yield* new PresentationError(state.reason ?? "unavailable");
    return state.page.nodeInstanceId;
  });

/**
 * Keeps a Session list current: it rereads after every committed Session or
 * turn change, and every two seconds while a turn runs. Bursts coalesce into
 * one read; a lost subscription rereads the list, which names the Node
 * instance now answering, and resubscribes to it, so a restarted Node recovers.
 * While the Node stays down, each retry reads the list once.
 */
export const watchSessionList = Effect.fn("Presentation.watchSessionList")(
  function* (view: SessionListView) {
    const changes = yield* NodeChanges;
    const committed = Stream.unwrap(
      Effect.map(nodeInstance(view), (instanceId) => changes.watch(instanceId)),
    ).pipe(
      Stream.filter(touchesSessions),
      Stream.tapError(() => view.refresh),
      Stream.retry(Schedule.spaced(RESUBSCRIBE_AFTER)),
      Stream.repeat(Schedule.spaced(RESUBSCRIBE_AFTER)),
    );
    const active = Stream.tick(ACTIVE_REFRESH_EVERY).pipe(
      Stream.mapEffect(() => view.read),
      Stream.filter(hasRunningTurn),
    );
    yield* Stream.merge(committed, active).pipe(
      Stream.debounce(COALESCE_WITHIN),
      Stream.runForEach(() => view.refresh),
    );
  },
);
