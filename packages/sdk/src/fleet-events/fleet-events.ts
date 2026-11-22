import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { watchFleetEventsStream } from "./effect.js";
import type { FleetNode, FleetStreamItem } from "./item.js";

/**
 * One live stream across every connected Node: Session status, turn state,
 * inbox items and Node health, tagged with the Node they came from. The SDK
 * builds each `events.watch` subscribe message, validates every frame's size,
 * schema and correlation, resumes each Node from its last cursor and drops an
 * event it already handed on. A Node that goes quiet for the fleet ask
 * deadline (`FLEET_ASK_DEADLINE_MS`) or fails to subscribe shows `unknown`
 * while the others go on; a `gap` says events may be missing or repeated.
 * The first subscription of a Node starts at its oldest retained event, so a
 * client that folds the items holds each Session's current status. Stopping
 * iteration cancels every subscription.
 *
 * @example
 * for await (const item of watchFleetEvents(nodes, { newId })) render(item);
 */
export const watchFleetEvents = (
  nodes: readonly FleetNode[],
  options: {
    /** Fresh message IDs, one per subscription, from the caller's generator. */
    readonly newId: (prefix: "request") => string;
  },
): AsyncIterable<FleetStreamItem> =>
  Stream.toAsyncIterable(
    watchFleetEventsStream(nodes, {
      nextId: (prefix) => Effect.sync(() => options.newId(prefix)),
    }),
  );
