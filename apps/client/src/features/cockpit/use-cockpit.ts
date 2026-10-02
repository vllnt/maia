import { useEffect, useState } from "react";

import {
  type Cockpit,
  type CockpitClient,
  type CockpitState,
  makeCockpit,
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
import type { SessionAttach } from "@maiaos/client-core/session-view";
import { Effect, Option, Schedule, Stream } from "effect";

import { launchEffect } from "../../platform/runtime";

import type { CockpitPlatform, NodePlatform } from "./platform-port";

type Ready = Extract<CockpitPlatform, { availability: "desktop-local" }>;

/** One Node's cockpit and the client its actions use. */
export type NodeCockpit = {
  readonly attach?: SessionAttach;
  readonly client: CockpitClient;
  readonly cockpit: Cockpit;
  readonly node: NodeEntry;
};

/** A Node added with `maia node add` appears within this interval. */
const REMOTE_LIST_EVERY = "60 seconds";

type Sinks = {
  readonly setCockpits: (cockpits: readonly NodeCockpit[]) => void;
  readonly setNodes: (nodes: readonly NodeView[]) => void;
  readonly setState: (nodeId: string, state: CockpitState) => void;
};

const mirror = <TValue>(
  stream: Stream.Stream<TValue>,
  sink: (value: TValue) => void,
) =>
  Stream.runForEach(stream, (value) =>
    Effect.sync(() => {
      sink(value);
    }),
  );

const listKey = (remotes?: readonly RemoteNodeSummary[]): string =>
  remotes === undefined ? "" : JSON.stringify(remotes);

/**
 * The registered remote Nodes, read again every minute. A failed read
 * keeps the last list; before any answer it means none, so the local
 * cockpit never waits on it.
 */
function useRemoteNodes(platform: CockpitPlatform) {
  const [remotes, setRemotes] = useState<readonly RemoteNodeSummary[]>();
  useEffect(() => {
    if (platform.availability !== "desktop-local") return;
    return launchEffect(
      readRemoteNodes(platform.client).pipe(
        Effect.option,
        Effect.tap((listed) =>
          Effect.sync(() => {
            setRemotes((previous) => {
              const next = Option.getOrElse(listed, () => previous ?? []);
              return listKey(next) === listKey(previous) ? previous : next;
            });
          }),
        ),
        Effect.repeat(Schedule.spaced(REMOTE_LIST_EVERY)),
      ),
    );
  }, [platform]);
  return remotes;
}

const notReady = (
  registry: NodeRegistry,
  remotes: readonly RemoteNodeSummary[],
) =>
  Effect.forEach(
    remotes.filter((remote) => remote.state !== "ready"),
    (remote) =>
      Effect.ignore(
        registry.recordFailure(
          remoteNodeEntry(remote).nodeId,
          `It is ${remote.state}, not ready.`,
        ),
      ),
    { discard: true },
  );

const startCockpit = (
  registry: NodeRegistry,
  node: NodeEntry,
  platform: NodePlatform,
) =>
  makeCockpit({
    client: platform.client,
    instance: platform.instance,
    nodeId: node.nodeId,
    registry,
  }).pipe(
    Effect.provide(platform.changes),
    Effect.map((cockpit): NodeCockpit => ({
      ...(platform.attach === undefined ? {} : { attach: platform.attach }),
      client: platform.client,
      cockpit,
      node,
    })),
  );

/** The local Node and every registered remote Node that is `ready`. */
const reachable = (
  platform: Ready,
  remotes: readonly RemoteNodeSummary[],
): readonly { readonly node: NodeEntry; readonly platform: NodePlatform }[] => [
  { node: LOCAL_NODE, platform },
  ...remotes
    .filter((remote) => remote.state === "ready")
    .map((remote) => ({
      node: remoteNodeEntry(remote),
      platform: platform.remote(remote.name),
    })),
];

/**
 * One registry over every Node and one cockpit per reachable Node, all
 * mirrored into React until the scope closes. A Node that is not `ready`
 * gets no cockpit; the registry says why.
 */
const run = (
  platform: Ready,
  remotes: readonly RemoteNodeSummary[],
  sinks: Sinks,
) =>
  Effect.gen(function* () {
    const registry = yield* makeNodeRegistry([
      LOCAL_NODE,
      ...remotes.map(remoteNodeEntry),
    ]);
    yield* notReady(registry, remotes);
    const cockpits = yield* Effect.forEach(
      reachable(platform, remotes),
      (target) => startCockpit(registry, target.node, target.platform),
    );
    yield* Effect.sync(() => {
      sinks.setCockpits(cockpits);
    });
    yield* Effect.forkScoped(mirror(registry.watch, sinks.setNodes));
    yield* Effect.forEach(
      cockpits,
      ({ cockpit, node }) =>
        mirror(cockpit.changes, (state) => {
          sinks.setState(node.nodeId, state);
        }),
      { concurrency: "unbounded", discard: true },
    );
  }).pipe(Effect.scoped);

/**
 * Mounts a cockpit for the local Node and for each registered remote Node.
 * A changed registration remounts them; unmounting closes their scope,
 * which ends every change feed and runtime read.
 */
export function useCockpit(platform: CockpitPlatform) {
  const remotes = useRemoteNodes(platform);
  const [cockpits, setCockpits] = useState<readonly NodeCockpit[]>([]);
  const [states, setStates] = useState<ReadonlyMap<string, CockpitState>>(
    () => new Map(),
  );
  const [nodes, setNodes] = useState<readonly NodeView[]>([]);
  useEffect(() => {
    if (platform.availability !== "desktop-local" || remotes === undefined)
      return;
    const interrupt = launchEffect(
      run(platform, remotes, {
        setCockpits,
        setNodes,
        setState: (nodeId, state) => {
          setStates((previous) => new Map(previous).set(nodeId, state));
        },
      }),
    );
    return () => {
      setCockpits([]);
      setStates(new Map());
      interrupt();
    };
  }, [platform, remotes]);
  return { cockpits, nodes, states };
}
