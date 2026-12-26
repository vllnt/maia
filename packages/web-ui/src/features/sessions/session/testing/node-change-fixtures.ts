import type { MaiaClientError, NodeChange } from "@maiaos/sdk";
import { Effect, Queue, Stream } from "effect";

import type { NodeChanges } from "../../../../host/index.js";

/** A change feed the test drives: each change it pushes reaches the read as the Node's feed would deliver it. */
export const fakeFeed = () => {
  const changes = Effect.runSync(
    Queue.unbounded<NodeChange, MaiaClientError>(),
  );
  const watched: string[] = [];
  const source: NodeChanges = {
    watchNodeChanges: (instanceId) => {
      watched.push(instanceId);
      return Stream.fromQueue(changes);
    },
  };
  return {
    push: (change: NodeChange) => Queue.offer(changes, change),
    source,
    watched,
  };
};

export type Feed = ReturnType<typeof fakeFeed>;

/** A change the Node committed to records of these types. */
export const committed = (...aggregateTypes: string[]): NodeChange => ({
  aggregateTypes,
  kind: "records",
});
