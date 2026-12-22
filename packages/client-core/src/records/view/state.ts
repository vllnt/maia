import type {
  CollectionState,
  PresentationErrorReason,
} from "../../presentation/index.js";

import type { ReloadReason, Snapshot } from "./held.js";

/** What a view can do for its renderer; `available` carries the records. */
export type RecordsCapability =
  "available" | "denied" | "offline" | "unavailable";

/**
 * What a renderer shows. Until the first answer the capability is `loading`.
 * A Node that lacks the list (`unavailable`), a transport that refuses it
 * (`denied`) and a Node that does not answer (`offline`) carry no records, so
 * a renderer cannot show stale or sample data in them.
 */
export type RecordsState<TRecord> =
  | {
      readonly capability: "available";
      readonly generation: number;
      /** In the order the Node listed them; a record that a change added comes last. */
      readonly records: readonly TRecord[];
      /** A read of the whole list runs, and `records` stay as held. */
      readonly refreshing: boolean;
      /** Set on the state a reload produced; a read of one record keeps it, the next read of the list replaces it. */
      readonly reloaded?: true;
      readonly reloadReason?: ReloadReason;
      /** The Node holds more records than the cap, so `records` omits some. */
      readonly truncated: boolean;
    }
  | { readonly capability: "loading"; readonly generation: number }
  | {
      readonly capability: Exclude<RecordsCapability, "available">;
      readonly generation: number;
      /** Why the read failed, finer than the capability. */
      readonly reason: PresentationErrorReason;
    };

/** A refused, unsupported or unanswered read names the matching capability. */
const capabilityOf = (
  reason: PresentationErrorReason,
): Exclude<RecordsCapability, "available"> =>
  reason === "denied" || reason === "unavailable" ? reason : "offline";

/** The renderer's state for one state of the view's collection. */
export const toState = <TRecord>({
  generation,
  page,
  reason,
  status,
}: CollectionState<Snapshot<TRecord>>): RecordsState<TRecord> => {
  if (status === "error") {
    const failure = reason ?? "offline";
    return {
      capability: capabilityOf(failure),
      generation,
      reason: failure,
    };
  }
  if (page === undefined) return { capability: "loading", generation };
  return {
    capability: "available",
    generation,
    records: [...page.rows.values()].map((held) => held.record),
    refreshing: status === "loading",
    ...(page.reload === undefined
      ? {}
      : { reloaded: true, reloadReason: page.reload }),
    truncated: page.truncated,
  };
};
