import type { NodeApiObservationSubscribe } from "@maiaos/protocol";
import * as Stream from "effect/Stream";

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

/** One raw Node frame from the relay, or why the relay closed. */
export type NodeChangesRelayEvent =
  | { readonly kind: "closed"; readonly reason: string }
  | { readonly kind: "frame"; readonly text: string };

/**
 * A platform's observation relay: it sends `subscribe` to the Node with its
 * own credential, passes each text frame to `onEvent`, and resolves to a
 * function that cancels the subscription.
 */
export type NodeChangesTransport = (
  subscribe: NodeChangesSubscribe,
  onEvent: (event: NodeChangesRelayEvent) => void,
) => Promise<() => Promise<void> | void>;

/**
 * Change signals of one Node instance. The SDK builds the subscribe message
 * and validates every frame's size, schema and correlation. Iteration ends
 * after a terminal frame and throws `MaiaClientError` when the relay closes
 * or sends an invalid frame; stopping the iteration cancels the subscription.
 *
 * @example
 * for await (const change of watchNodeChanges(relay, { instanceId, messageId }))
 *   refresh(change);
 */
export const watchNodeChanges = (
  transport: NodeChangesTransport,
  options: { readonly instanceId: string; readonly messageId: string },
): AsyncIterable<NodeChange> =>
  Stream.toAsyncIterable(watchNodeChangesStream(transport, options));
