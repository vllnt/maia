import type { NodeApiObservationFrame } from "@maiaos/sdk";
import { Context, Duration, Effect, Layer, Schedule, Stream } from "effect";

import type { PresentationError } from "./service.js";
import type { SessionListState, SessionListView } from "./session-view.js";

export type ChangedAggregate = {
  readonly id: string;
  readonly revision: string;
  readonly type: string;
};

/** A change the Node committed, or a fresh snapshot to reconcile against. */
export type NodeChange =
  | {
      readonly aggregateTypes: readonly string[];
      /** Each committed record's exact target and revision, in Node order. */
      readonly changed?: readonly ChangedAggregate[];
      readonly kind: "records";
    }
  | { readonly kind: "resync" };

export type NodeChangesService = {
  /**
   * Change signals of one Node instance. The stream ends after a terminal
   * frame; watchers resubscribe and reconcile from the next snapshot.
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

/** Commits and snapshots are the frames that can leave a view stale. */
export const changeFromFrame = (
  frame: NodeApiObservationFrame,
): NodeChange | undefined => {
  if (frame.kind === "event")
    return {
      aggregateTypes: frame.data.records.map((record) => record.aggregateType),
      changed: frame.data.records.map((record) => ({
        id: record.aggregateId,
        revision: record.aggregateRevision,
        type: record.aggregateType,
      })),
      kind: "records",
    };
  if (frame.kind === "snapshot") return { kind: "resync" };
  return undefined;
};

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
