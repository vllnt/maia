import type { NodeChange } from "@maiaos/sdk";
import { Context, Duration, Effect, Layer, Schedule, Stream } from "effect";

import type { PresentationError } from "./service.js";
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

const nodeInstance = (view: SessionListView) =>
  view.read.pipe(
    Effect.map((state) => state.page?.nodeInstanceId),
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(200)),
      until: (instanceId) => instanceId !== undefined,
    }),
    Effect.map((instanceId) => instanceId ?? ""),
  );

/**
 * Keeps a Session list current: it rereads after every committed Session or
 * turn change, and every two seconds while a turn runs. Bursts coalesce into
 * one read; a lost subscription resubscribes.
 */
export const watchSessionList = Effect.fn("Presentation.watchSessionList")(
  function* (view: SessionListView) {
    const changes = yield* NodeChanges;
    const instanceId = yield* nodeInstance(view);
    const committed = changes
      .watch(instanceId)
      .pipe(
        Stream.filter(touchesSessions),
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
