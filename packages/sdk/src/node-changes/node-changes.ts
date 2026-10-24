import type {
  NodeApiObservationFrame,
  NodeApiObservationSubscribe,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { StreamRelay } from "../stream/index.js";

import { watchNodeChangesStream } from "./effect.js";

export type ChangedAggregate = {
  readonly id: string;
  readonly revision: string;
  readonly type: string;
};

/** A change the Node committed, or a fresh snapshot to reconcile against. */
export type NodeChange =
  | {
      readonly aggregateTypes: readonly string[];
      /** Each committed record's exact target and revision, in Node order. */
      readonly changed?: readonly ChangedAggregate[];
      readonly kind: "records";
    }
  | { readonly kind: "resync" };

/** The `observe.events` subscribe message without its credential. */
export type NodeChangesSubscribe = Omit<
  NodeApiObservationSubscribe,
  "authentication"
>;

/** Commits and snapshots are the frames that can leave a client's copy stale. */
export const reduceNodeChanges = (
  frame: NodeApiObservationFrame,
): NodeChange | undefined => {
  if (frame.kind === "event")
    return {
      aggregateTypes: frame.data.records.map((record) => record.aggregateType),
      changed: frame.data.records.map((record) => ({
        id: record.aggregateId,
        revision: record.aggregateRevision,
        type: record.aggregateType,
      })),
      kind: "records",
    };
  if (frame.kind === "snapshot") return { kind: "resync" };
  return undefined;
};

/**
 * Change signals of one Node instance. The SDK builds each subscribe
 * message, validates every frame's size, schema and correlation, and
 * resubscribes from the last cursor when the relay closes; a gap or a
 * cursor, policy or scope reset yields a `resync`. Iteration throws
 * `MaiaClientError` on an invalid frame or the Node's error frame, and a
 * `remote_error` whose `remoteError.code` says why the Node ended the watch
 * for good: `epoch_changed` (the Node restarted; read its new instance and
 * watch that one), `policy_revoked` or `principal_changed` (authenticate
 * again). Stopping it cancels the subscription.
 *
 * @example
 * for await (const change of watchNodeChanges(relay, { instanceId, newId }))
 *   refresh(change);
 */
export const watchNodeChanges = (
  relay: StreamRelay<NodeChangesSubscribe>,
  options: {
    readonly instanceId: string;
    /** Fresh message IDs, one per subscription, from the caller's generator. */
    readonly newId: (prefix: "request") => string;
  },
): AsyncIterable<NodeChange> =>
  Stream.toAsyncIterable(
    watchNodeChangesStream(relay, {
      instanceId: options.instanceId,
      nextId: (prefix) => Effect.sync(() => options.newId(prefix)),
    }),
  );
