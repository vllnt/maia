import { Clock, Data, Duration, Effect, Stream, SubscriptionRef } from "effect";

/**
 * One Node the client can address; the label names it for people. A remote
 * Node also carries the SSH host its local Node registered.
 */
export type NodeEntry = {
  readonly address?: string;
  readonly hostLabel: string;
  readonly kind: "local" | "remote";
  readonly nodeId: string;
};

/**
 * What the client knows from its own exchanges: `connecting` before any
 * answer or while the bridge to a remote Node is still opening, `ready`
 * after a recent successful exchange, `stale` when that exchange is older
 * than the freshness window and `unreachable` when the latest exchange
 * failed, with its reason.
 */
export type NodeHealth = "connecting" | "ready" | "stale" | "unreachable";

/** The failure code of a request that waited for a remote bridge to open. */
export const NODE_CONNECTING = "node_connecting";

/** The failure reason when the Node rejects the credential. */
export const NODE_AUTH = "auth";

export type NodeView = NodeEntry & {
  readonly health: NodeHealth;
  /** The Node process instance last seen; a change means it restarted. */
  readonly instanceId?: string;
  readonly lastContactAt?: number;
  readonly lastFailure?: string;
};

type NodeRecord = {
  readonly entry: NodeEntry;
  readonly instanceId?: string;
  readonly lastContactAt?: number;
  readonly lastFailure?: string;
  readonly lastFailureAt?: number;
};

export class NodeRegistryError extends Data.TaggedError("NodeRegistryError")<{
  readonly message: string;
  readonly nodeId: string;
}> {}

export const DEFAULT_STALE_AFTER = Duration.seconds(30);

/** The Desktop's own Node. */
export const LOCAL_NODE: NodeEntry = {
  hostLabel: "This computer",
  kind: "local",
  nodeId: "local",
};

/**
 * A Node the local Node registered (`maia node install`). Requests name it by its
 * registered name; the view shows its host but never sends it.
 */
export const remoteNodeEntry = (record: {
  readonly host: string;
  readonly name: string;
}): NodeEntry => ({
  address: record.host,
  hostLabel: record.name,
  kind: "remote",
  nodeId: `remote:${record.name}`,
});

export const projectNodeHealth = (
  record: NodeRecord,
  now: number,
  staleAfterMillis: number,
): NodeHealth => {
  const { lastContactAt, lastFailure, lastFailureAt } = record;
  if (lastContactAt === undefined && lastFailureAt === undefined)
    return "connecting";
  if (
    lastFailureAt !== undefined &&
    (lastContactAt === undefined || lastFailureAt >= lastContactAt)
  )
    return lastFailure === NODE_CONNECTING ? "connecting" : "unreachable";
  return lastContactAt !== undefined && now - lastContactAt > staleAfterMillis
    ? "stale"
    : "ready";
};

const view = (
  record: NodeRecord,
  now: number,
  staleAfterMillis: number,
): NodeView => ({
  ...record.entry,
  health: projectNodeHealth(record, now, staleAfterMillis),
  ...(record.instanceId === undefined ? {} : { instanceId: record.instanceId }),
  ...(record.lastContactAt === undefined
    ? {}
    : { lastContactAt: record.lastContactAt }),
  ...(record.lastFailure === undefined
    ? {}
    : { lastFailure: record.lastFailure }),
});

/** Contact times alone do not count as a change people need to see. */
const sameHealth = (
  left: readonly NodeView[],
  right: readonly NodeView[],
): boolean =>
  left.length === right.length &&
  left.every((item, index) => {
    const other = right[index];
    return (
      item.nodeId === other?.nodeId &&
      item.health === other.health &&
      item.instanceId === other.instanceId &&
      item.lastFailure === other.lastFailure
    );
  });

export type NodeRegistry = {
  /** Every Node with its health as of now. */
  readonly nodes: Effect.Effect<readonly NodeView[]>;
  /** Records a successful exchange with the Node instance that answered. */
  readonly recordContact: (
    nodeId: string,
    instanceId?: string,
  ) => Effect.Effect<void, NodeRegistryError>;
  /**
   * Records a failed exchange with a bounded reason: a code, or the last
   * line ssh printed for a remote Node.
   */
  readonly recordFailure: (
    nodeId: string,
    reason: string,
  ) => Effect.Effect<void, NodeRegistryError>;
  /**
   * Replaces the Nodes it lists, in this order. A Node it already lists
   * keeps its exchanges; the registry forgets a removed one.
   */
  readonly setEntries: (entries: readonly NodeEntry[]) => Effect.Effect<void>;
  /**
   * Health over time: emits on every exchange and when a Node turns stale
   * without one, never repeating an unchanged list.
   */
  readonly watch: Stream.Stream<readonly NodeView[]>;
};

type Records = SubscriptionRef.SubscriptionRef<ReadonlyMap<string, NodeRecord>>;

const projectAll =
  (staleAfterMillis: number) => (map: ReadonlyMap<string, NodeRecord>) =>
    Effect.map(Clock.currentTimeMillis, (now) =>
      [...map.values()].map((record) => view(record, now, staleAfterMillis)),
    );

const changeRecord =
  (records: Records) =>
  (nodeId: string, update: (record: NodeRecord, now: number) => NodeRecord) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const current = yield* SubscriptionRef.get(records);
      const record = current.get(nodeId);
      if (record === undefined)
        return yield* new NodeRegistryError({
          message: "This Node is not registered on this client.",
          nodeId,
        });
      yield* SubscriptionRef.set(
        records,
        new Map(current).set(nodeId, update(record, now)),
      );
    });

const failed =
  (reason: string) =>
  (record: NodeRecord, now: number): NodeRecord => ({
    ...record,
    lastFailure: reason,
    lastFailureAt: now,
  });

const watchRecords = (records: Records, staleAfterMillis: number) =>
  Stream.merge(
    SubscriptionRef.changes(records),
    Stream.tick(Duration.millis(Math.max(1000, staleAfterMillis / 2))).pipe(
      Stream.mapEffect(() => SubscriptionRef.get(records)),
    ),
  ).pipe(
    Stream.mapEffect(projectAll(staleAfterMillis)),
    Stream.changesWith(sameHealth),
  );

/** The records of `entries`, keeping each listed Node's exchanges. */
const relisted = (
  current: ReadonlyMap<string, NodeRecord>,
  entries: readonly NodeEntry[],
): ReadonlyMap<string, NodeRecord> =>
  new Map(
    entries.map((entry) => [
      entry.nodeId,
      { ...current.get(entry.nodeId), entry },
    ]),
  );

export const makeNodeRegistry = (
  entries: readonly NodeEntry[] = [LOCAL_NODE],
  staleAfter: Duration.Input = DEFAULT_STALE_AFTER,
): Effect.Effect<NodeRegistry> =>
  Effect.map(
    SubscriptionRef.make<ReadonlyMap<string, NodeRecord>>(
      new Map(entries.map((entry) => [entry.nodeId, { entry }])),
    ),
    (records): NodeRegistry => {
      const staleAfterMillis = Duration.toMillis(staleAfter);
      const change = changeRecord(records);
      return {
        nodes: SubscriptionRef.get(records).pipe(
          Effect.flatMap(projectAll(staleAfterMillis)),
        ),
        recordContact: (nodeId, instanceId) =>
          change(nodeId, (record, now) => ({
            ...record,
            instanceId: instanceId ?? record.instanceId,
            lastContactAt: now,
          })),
        recordFailure: (nodeId, reason) => change(nodeId, failed(reason)),
        setEntries: (next) =>
          SubscriptionRef.update(records, (current) => relisted(current, next)),
        watch: watchRecords(records, staleAfterMillis),
      };
    },
  );
