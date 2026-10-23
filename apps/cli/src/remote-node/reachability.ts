import type { RemoteNodeRecord } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import {
  openRemoteBridge,
  type RemoteBridge,
  type SshLayer,
} from "./connector.js";

const CHECK_DEADLINE = Duration.seconds(12);

/**
 * What this CLI observes at this moment, never a recorded health: `reachable`
 * when the bridge greeted as the recorded release, `stale` when it greeted
 * as another one, `unreachable` with the reason, `unknown` when nothing
 * answered in time, and `not_checked` for a Node that is not ready.
 */
export type Reachability =
  | {
      readonly latencyMs: number;
      readonly lifecycle: string;
      readonly pid: number;
      readonly pressure: string;
      readonly state: "reachable";
      readonly trees: { readonly capacity: number; readonly used: number };
      readonly version: string;
    }
  | { readonly reason: string; readonly state: "not_checked" }
  | { readonly reason: string; readonly state: "stale" }
  | { readonly reason: string; readonly state: "unknown" }
  | { readonly reason: string; readonly state: "unreachable" };

const greeted = (
  node: RemoteNodeRecord,
  bridge: Pick<RemoteBridge, "status" | "version">,
  latencyMs: number,
): Reachability =>
  node.maiaVersion === undefined || bridge.version === node.maiaVersion
    ? {
        latencyMs,
        lifecycle: bridge.status.lifecycle,
        pid: bridge.status.pid,
        pressure: bridge.status.processResources.pressure,
        state: "reachable",
        trees: {
          capacity: bridge.status.processResources.admission.capacity,
          used: bridge.status.processResources.admission.usedTrees,
        },
        version: bridge.version,
      }
    : {
        reason: `it answers as maia-node ${bridge.version}, recorded ${node.maiaVersion}`,
        state: "stale",
      };

const checkReachability = (
  node: RemoteNodeRecord,
  ssh?: SshLayer,
): Effect.Effect<Reachability> =>
  node.state === "ready"
    ? Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const bridge = yield* Effect.flatMap(Effect.scope, (scope) =>
          openRemoteBridge(node, scope, ssh),
        );
        const finished = yield* Clock.currentTimeMillis;
        return greeted(node, bridge, finished - started);
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: CHECK_DEADLINE,
          orElse: () =>
            Effect.succeed<Reachability>({
              reason: `no answer within ${Duration.format(CHECK_DEADLINE)}`,
              state: "unknown",
            }),
        }),
        Effect.catch((error) =>
          Effect.succeed<Reachability>({
            reason: error.message,
            state: "unreachable",
          }),
        ),
      )
    : Effect.succeed({ reason: `it is ${node.state}`, state: "not_checked" });

/**
 * Each Node with whether this machine reaches it now, four checks at a time
 * and in registry order. A host that fails or stays silent gets a verdict of
 * its own and never fails the others.
 */
export const withReachability = (
  nodes: readonly RemoteNodeRecord[],
  ssh?: SshLayer,
) =>
  Effect.forEach(
    nodes,
    (node) =>
      Effect.map(checkReachability(node, ssh), (reachability) => ({
        ...node,
        reachability,
      })),
    { concurrency: 4 },
  );
