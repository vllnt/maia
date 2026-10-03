import { useEffect, useMemo, useState } from "react";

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

import { launchEffect } from "../../../platform/runtime";

import type { CockpitPlatform, NodePlatform } from "./platform-port";

type Ready = Extract<CockpitPlatform, { availability: "desktop-local" }>;

/** One Node's cockpit and the client its actions use. */
export type NodeCockpit = {
  readonly attach?: SessionAttach;
  readonly client: CockpitClient;
  readonly cockpit: Cockpit;
  readonly node: NodeEntry;
};

/** A Node added with `maia node install` appears within this interval. */
const REMOTE_LIST_EVERY = "60 seconds";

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

type StateSink = (nodeId: string, state: CockpitState) => void;

/** Mirrors each cockpit's state until the scope closes. */
const mirrorStates = (cockpits: readonly NodeCockpit[], setState: StateSink) =>
  Effect.forEach(
    cockpits,
    ({ cockpit, node }) =>
      mirror(cockpit.changes, (state) => {
        setState(node.nodeId, state);
      }),
    { concurrency: "unbounded", discard: true },
  );

type Local = {
  readonly cockpit: NodeCockpit;
  readonly registry: NodeRegistry;
};

/** The registry and the local Node's cockpit, independent of any remote. */
const runLocal = (
  platform: Ready,
  sinks: {
    readonly setLocal: (local?: Local) => void;
    readonly setNodes: (nodes: readonly NodeView[]) => void;
    readonly setState: StateSink;
  },
) =>
  Effect.gen(function* () {
    const registry = yield* makeNodeRegistry([LOCAL_NODE]);
    const cockpit = yield* startCockpit(registry, LOCAL_NODE, platform);
    yield* Effect.sync(() => {
      sinks.setLocal({ cockpit, registry });
    });
    yield* Effect.forkScoped(mirror(registry.watch, sinks.setNodes));
    yield* mirrorStates([cockpit], sinks.setState);
  }).pipe(Effect.scoped);

/**
 * One cockpit per registered remote Node that is `ready`; a Node that is not
 * gets none, and the registry says why.
 */
const runRemotes = (
  input: {
    readonly local: Local;
    readonly platform: Ready;
    readonly remotes: readonly RemoteNodeSummary[];
  },
  sinks: {
    readonly setRemotes: (cockpits: readonly NodeCockpit[]) => void;
    readonly setState: StateSink;
  },
) =>
  Effect.gen(function* () {
    const { local, platform, remotes } = input;
    const { registry } = local;
    yield* registry.setEntries([LOCAL_NODE, ...remotes.map(remoteNodeEntry)]);
    yield* notReady(registry, remotes);
    const ready = remotes.filter((remote) => remote.state === "ready");
    const cockpits = yield* Effect.forEach(ready, (remote) =>
      startCockpit(
        registry,
        remoteNodeEntry(remote),
        platform.remote(remote.name),
      ),
    );
    yield* Effect.sync(() => {
      sinks.setRemotes(cockpits);
    });
    yield* mirrorStates(cockpits, sinks.setState);
  }).pipe(Effect.scoped);

type States = ReadonlyMap<string, CockpitState>;
type SetStates = (update: (states: States) => States) => void;

const withState =
  (setStates: SetStates): StateSink =>
  (nodeId, state) => {
    setStates((previous) => new Map(previous).set(nodeId, state));
  };

/** The local Node's cockpit, mounted at once and kept for the platform's life. */
function useLocalCockpit(platform: CockpitPlatform, setStates: SetStates) {
  const [local, setLocal] = useState<Local>();
  const [nodes, setNodes] = useState<readonly NodeView[]>([]);
  useEffect(() => {
    if (platform.availability !== "desktop-local") return;
    const interrupt = launchEffect(
      runLocal(platform, {
        setLocal,
        setNodes,
        setState: withState(setStates),
      }),
    );
    return () => {
      setLocal(undefined);
      interrupt();
    };
  }, [platform, setStates]);
  return { local, nodes };
}

/** Forgets every remote Node's state; the local Node's stays. */
const localOnly = (states: States): States =>
  new Map([...states].filter(([nodeId]) => nodeId === LOCAL_NODE.nodeId));

/** The remote cockpits; a changed registration remounts these alone. */
function useRemoteCockpits(
  platform: CockpitPlatform,
  local: Local | undefined,
  setStates: SetStates,
) {
  const remotes = useRemoteNodes(platform);
  const [remoteCockpits, setRemoteCockpits] = useState<readonly NodeCockpit[]>(
    [],
  );
  useEffect(() => {
    if (
      platform.availability !== "desktop-local" ||
      local === undefined ||
      remotes === undefined
    )
      return;
    const interrupt = launchEffect(
      runRemotes(
        { local, platform, remotes },
        { setRemotes: setRemoteCockpits, setState: withState(setStates) },
      ),
    );
    return () => {
      setRemoteCockpits([]);
      setStates(localOnly);
      interrupt();
    };
  }, [local, platform, remotes, setStates]);
  return remoteCockpits;
}

/**
 * Mounts the local Node's cockpit at once and one cockpit per registered
 * remote Node once the list arrives; the local cockpit never waits for the
 * list or remounts with it. Unmounting closes every scope, which ends each
 * change feed and runtime read.
 */
export function useCockpit(platform: CockpitPlatform) {
  const [states, setStates] = useState<States>(() => new Map());
  const { local, nodes } = useLocalCockpit(platform, setStates);
  const remoteCockpits = useRemoteCockpits(platform, local, setStates);
  const cockpits = useMemo(
    () => (local === undefined ? [] : [local.cockpit, ...remoteCockpits]),
    [local, remoteCockpits],
  );
  return { cockpits, nodes, states };
}
