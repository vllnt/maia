import type { RemoteNodeRecord } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { openRemoteBridge } from "./connector.js";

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
      readonly pid: number;
      readonly state: "reachable";
      readonly version: string;
    }
  | { readonly reason: string; readonly state: "not_checked" }
  | { readonly reason: string; readonly state: "stale" }
  | { readonly reason: string; readonly state: "unknown" }
  | { readonly reason: string; readonly state: "unreachable" };

const greeted = (
  node: RemoteNodeRecord,
  bridge: {
    readonly status: { readonly pid: number };
    readonly version: string;
  },
  latencyMs: number,
): Reachability =>
  node.maiaVersion === undefined || bridge.version === node.maiaVersion
    ? {
        latencyMs,
        pid: bridge.status.pid,
        state: "reachable",
        version: bridge.version,
      }
    : {
        reason: `it answers as maia-node ${bridge.version}, recorded ${node.maiaVersion}`,
        state: "stale",
      };

export const checkReachability = (
  node: RemoteNodeRecord,
): Effect.Effect<Reachability> =>
  node.state === "ready"
    ? Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const bridge = yield* Effect.flatMap(Effect.scope, (scope) =>
          openRemoteBridge(node, scope),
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
