import type { RemoteNodeRecord } from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import * as Clock from "effect/Clock";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { newCliIdentifier } from "../local-node/index.js";

import {
  openRemoteBridge,
  type RemoteBridge,
  type SshLayer,
} from "./connector.js";
import {
  ACTIVE_SESSIONS_QUERY,
  type NodeReading,
  READING_DEADLINE,
  readingOf,
  unknownReading,
} from "./reading/index.js";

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
  | {
      readonly reason: string;
      readonly state: "stale";
      /** The release the bridge greeted as, which is not the recorded one. */
      readonly version: string;
    }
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
        version: bridge.version,
      };

/** What this CLI observed of a Node: how it reaches it, and the reading it answered with. */
type Observed = {
  readonly reachability: Reachability;
  readonly reading: NodeReading;
};

/** A Node that gave no reading is unknown, whatever the reason. */
const withoutReading = (
  reachability: Exclude<Reachability, { readonly state: "reachable" }>,
): Observed => ({
  reachability,
  reading: unknownReading(reachability.reason),
});

/** The Sessions the Node runs now; none when it does not say, which a row shows as `-`. */
const activeSessionsOf = (client: LocalNodeEffectClient) =>
  newCliIdentifier("request").pipe(
    Effect.flatMap((messageId) =>
      client.listSessions(ACTIVE_SESSIONS_QUERY, { messageId }),
    ),
    Effect.map(({ items }) => items.length),
    Effect.catch(() => Effect.undefined),
  );

/** What a Node greeted with, how long it took, and the Sessions it runs now. */
const observeBridge = (node: RemoteNodeRecord, ssh?: SshLayer) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const bridge = yield* Effect.flatMap(Effect.scope, (scope) =>
      openRemoteBridge(node, scope, ssh),
    );
    const finished = yield* Clock.currentTimeMillis;
    const [activeSessions, status] = yield* Effect.all(
      [
        activeSessionsOf(bridge.client),
        Effect.flatMap(newCliIdentifier("request"), (messageId) =>
          bridge.client.status({ hostHealth: "pressure", messageId }),
        ).pipe(Effect.orElseSucceed(() => bridge.status)),
      ],
      { concurrency: 2 },
    );
    return {
      reachability: greeted(node, bridge, finished - started),
      reading: readingOf({
        activeSessions,
        now: yield* Clock.currentTimeMillis,
        status,
      }),
    };
  });

const checkReachability = (
  node: RemoteNodeRecord,
  ssh?: SshLayer,
): Effect.Effect<Observed, never, SecureRandom.SecureRandom> =>
  node.state === "ready"
    ? observeBridge(node, ssh).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: READING_DEADLINE,
          orElse: () =>
            Effect.succeed(
              withoutReading({
                reason: `no answer within ${Duration.format(READING_DEADLINE)}`,
                state: "unknown",
              }),
            ),
        }),
        Effect.catch((error) =>
          Effect.succeed(
            withoutReading({ reason: error.message, state: "unreachable" }),
          ),
        ),
      )
    : Effect.succeed(
        withoutReading({ reason: `it is ${node.state}`, state: "not_checked" }),
      );

/**
 * Each Node with whether this machine reaches it now and the reading it
 * answered with, four checks at a time and in registry order. A host that
 * fails or stays silent gets a verdict of its own and never fails the others.
 */
export const withReachability = (
  nodes: readonly RemoteNodeRecord[],
  ssh?: SshLayer,
) =>
  Effect.forEach(
    nodes,
    (node) =>
      Effect.map(checkReachability(node, ssh), (observed) => ({
        ...node,
        ...observed,
      })),
    { concurrency: 4 },
  );
