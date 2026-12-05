import {
  type Cockpit,
  type CockpitClient,
  CockpitError,
  type CockpitState,
  combineCockpits,
  makeCockpit,
  type NodeCockpitState,
  ReadAdmission,
  type ReadAdmissionService,
  readRemoteNodes,
  type RemoteNodeSummary,
} from "@maiaos/client-core/cockpit";
import {
  LOCAL_NODE,
  makeNodeRegistry,
  type NodeEntry,
  type NodeRegistry,
  type NodeView,
  remoteNodeEntry,
} from "@maiaos/client-core/node-registry";
import { pollingNodeChangesLayer } from "@maiaos/client-core/presentation";
import type { NodeApiEffectDiscoveryOptions } from "@maiaos/sdk/node/effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { CliNodeConnector } from "../local-node/index.js";

import { makeCockpitClient } from "./cockpit-client.js";
import {
  type HeldConnection,
  holdConnection,
  type OpenConnection,
} from "./node-connection.js";

/** Reads one Node serves for one dashboard at a time, leaving its other request slots to others. */
export const READS_IN_FLIGHT = 3;
/** No Node has a change feed here yet, so each cockpit reloads on this interval. */
const RELOAD_EVERY = "15 seconds";
/** A Node added with `maia node install` appears within this interval. */
const REMOTE_LIST_EVERY = "60 seconds";

/** One Node's cockpit and what its actions use. */
export type NodeCockpit = {
  /** Admits a read of this Node; a mutation never goes through it. */
  readonly admit: ReadAdmissionService;
  readonly client: CockpitClient;
  readonly cockpit: Cockpit;
  readonly node: NodeEntry;
};

const instanceOf = (
  held: HeldConnection,
): Effect.Effect<string, CockpitError> =>
  held.current.pipe(
    Effect.map(({ status }) => status.instanceId),
    Effect.mapError(
      () =>
        new CockpitError({
          message: "The Node has no live connection.",
          operation: "node.status",
          reason: "offline",
        }),
    ),
  );

/**
 * Opens a cockpit over a connection to `node` held in the caller's scope. Its
 * reads share one limit: the cockpit, and any read given `admit`, wait for a
 * permit before their deadline starts.
 */
export const openNodeCockpit = (
  registry: NodeRegistry,
  node: NodeEntry,
  open: OpenConnection,
): Effect.Effect<NodeCockpit, never, Scope.Scope | SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const held = yield* holdConnection(open);
    const client = makeCockpitClient(
      held,
      yield* Effect.context<SecureRandom.SecureRandom>(),
    );
    const admit = (yield* Semaphore.make(READS_IN_FLIGHT)).withPermits(1);
    const cockpit = yield* makeCockpit({
      client,
      instance: instanceOf(held),
      nodeId: node.nodeId,
      registry,
    }).pipe(
      Effect.provide(pollingNodeChangesLayer(RELOAD_EVERY)),
      Effect.provideService(ReadAdmission, admit),
    );
    const reload = Effect.provideService(cockpit.reload, ReadAdmission, admit);
    return { admit, client, cockpit: { ...cockpit, reload }, node };
  });

/** How the dashboard reaches Nodes: the local one, and a registered remote one by name. */
export type DashboardNodes = {
  readonly local: CliNodeConnector;
  readonly options: NodeApiEffectDiscoveryOptions;
  /** A remote Node's bridge lives in `scope`, which ends when the dashboard drops its connection or its registration changes. */
  readonly remote: (name: string, scope: Scope.Scope) => CliNodeConnector;
};

export type DashboardCockpits = {
  /** Every Node's state combined, once any Node has one. */
  readonly combined: Stream.Stream<CockpitState>;
  /** Every Node's health, including a Node that is not ready. */
  readonly nodes: Stream.Stream<readonly NodeView[]>;
  /** Each Node's own state, this computer's first. */
  readonly states: Stream.Stream<readonly NodeCockpitState[]>;
};

type States = SubscriptionRef.SubscriptionRef<
  ReadonlyMap<string, NodeCockpitState>
>;

/** What the remote Nodes' cockpits share with the local one. */
type Dashboard = {
  readonly nodes: DashboardNodes;
  readonly registry: NodeRegistry;
  readonly states: States;
};

const mirror = (states: States, { cockpit, node }: NodeCockpit) =>
  Effect.forkScoped(
    Stream.runForEach(cockpit.changes, (state) =>
      SubscriptionRef.update(states, (previous) =>
        new Map(previous).set(node.nodeId, { node, state }),
      ),
    ),
  );

const startRemote = (
  { nodes, registry, states }: Dashboard,
  remote: RemoteNodeSummary,
) => {
  const node = remoteNodeEntry(remote);
  const open: OpenConnection = (scope) =>
    nodes.remote(remote.name, scope)(nodes.options);
  return remote.state === "ready"
    ? Effect.flatMap(openNodeCockpit(registry, node, open), (opened) =>
        mirror(states, opened),
      )
    : Effect.ignore(
        registry.recordFailure(
          node.nodeId,
          `It is ${remote.state}, not ready.`,
        ),
      );
};

/**
 * A cockpit for each remote Node that is ready, until the list changes. A
 * Node that is not ready gets none, and the registry says why.
 */
const runRemotes = (
  dashboard: Dashboard,
  remotes: readonly RemoteNodeSummary[],
) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* SubscriptionRef.update(
        dashboard.states,
        (previous) =>
          new Map([...previous].filter(([id]) => id === LOCAL_NODE.nodeId)),
      );
      yield* dashboard.registry.setEntries([
        LOCAL_NODE,
        ...remotes.map(remoteNodeEntry),
      ]);
      yield* Effect.forEach(
        remotes,
        (remote) => startRemote(dashboard, remote),
        { concurrency: "unbounded", discard: true },
      );
      return yield* Effect.never;
    }),
  );

const sameRemotes = (
  left: readonly RemoteNodeSummary[],
  right: readonly RemoteNodeSummary[],
): boolean => JSON.stringify(left) === JSON.stringify(right);

/**
 * The registered remote Nodes, read again every minute. A failed read keeps
 * the last list, and before any answer it means none.
 */
const followRemotes = (dashboard: Dashboard, local: NodeCockpit) =>
  Stream.fromEffect(
    Effect.option(
      Effect.provideService(
        readRemoteNodes(local.client),
        ReadAdmission,
        local.admit,
      ),
    ),
  ).pipe(
    Stream.repeat(Schedule.spaced(REMOTE_LIST_EVERY)),
    Stream.filter(Option.isSome),
    Stream.map(({ value }) => value),
    Stream.changesWith(sameRemotes),
    Stream.switchMap((remotes) =>
      Stream.fromEffect(runRemotes(dashboard, remotes)),
    ),
    Stream.runDrain,
  );

/**
 * Opens a cockpit for this computer's Node at once and one for each ready
 * remote Node the local Node registered. The local cockpit never waits on the
 * list. Closing the scope ends every connection.
 */
export const dashboardCockpits = (
  nodes: DashboardNodes,
): Effect.Effect<
  DashboardCockpits,
  never,
  Scope.Scope | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const registry = yield* makeNodeRegistry([LOCAL_NODE]);
    const states = yield* SubscriptionRef.make<
      ReadonlyMap<string, NodeCockpitState>
    >(new Map());
    const local = yield* openNodeCockpit(registry, LOCAL_NODE, () =>
      nodes.local(nodes.options),
    );
    yield* mirror(states, local);
    yield* Effect.forkScoped(followRemotes({ nodes, registry, states }, local));
    const parts = SubscriptionRef.changes(states).pipe(
      Stream.map((held) => [...held.values()]),
    );
    return {
      combined: parts.pipe(Stream.map(combineCockpits)),
      nodes: registry.watch,
      states: parts,
    };
  });
