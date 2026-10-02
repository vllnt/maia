import { useEffect, useRef, useState } from "react";

import {
  type Cockpit,
  type CockpitState,
  makeCockpit,
} from "@maiaos/client-core/cockpit";
import {
  LOCAL_NODE,
  makeNodeRegistry,
  type NodeView,
} from "@maiaos/client-core/node-registry";
import { Effect, Stream } from "effect";

import { launchEffect } from "../../platform/runtime";

import type { CockpitPlatform } from "./platform-port";

type Ready = Extract<CockpitPlatform, { availability: "desktop-local" }>;

type Sinks = {
  readonly api: { current?: Cockpit };
  readonly setNodes: (nodes: readonly NodeView[]) => void;
  readonly setState: (state: CockpitState) => void;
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

/** One registry, one cockpit, both mirrored into React until the scope closes. */
const run = (platform: Ready, sinks: Sinks) =>
  Effect.gen(function* () {
    const registry = yield* makeNodeRegistry([LOCAL_NODE]);
    const cockpit = yield* makeCockpit({
      client: platform.client,
      instance: platform.instance,
      nodeId: LOCAL_NODE.nodeId,
      registry,
    }).pipe(Effect.provide(platform.changes));
    sinks.api.current = cockpit;
    yield* Effect.forkScoped(mirror(registry.watch, sinks.setNodes));
    yield* mirror(cockpit.changes, sinks.setState);
  }).pipe(Effect.scoped);

/**
 * Mounts one cockpit for the platform's Node. Unmounting closes its scope,
 * which ends the change feed and the runtime reads.
 */
export function useCockpit(platform: CockpitPlatform) {
  const api = useRef<Cockpit>(undefined);
  const [state, setState] = useState<CockpitState>();
  const [nodes, setNodes] = useState<readonly NodeView[]>([]);
  useEffect(() => {
    if (platform.availability !== "desktop-local") return;
    const interrupt = launchEffect(run(platform, { api, setNodes, setState }));
    return () => {
      api.current = undefined;
      interrupt();
    };
  }, [platform]);
  return { api, nodes, state };
}
