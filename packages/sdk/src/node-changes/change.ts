import type {
  NodeApiObservationFrame,
  NodeApiObservationSubscribe,
} from "@maiaos/protocol";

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
