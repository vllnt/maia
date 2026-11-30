import type { Fault } from "../../connection";
import type { Loaded } from "../../host";

/**
 * The value a review pane keeps after its read's new state: the read's
 * value once it answers, none once it fails (so a value the Node refused
 * never shows again), and the same one while a read is loading.
 */
export const keptAfter = <TValue>(
  state: Loaded<TValue, Fault>,
  kept: TValue | undefined,
): TValue | undefined => {
  if (state.status === "ready") return state.value;
  return state.status === "failed" ? undefined : kept;
};

/**
 * What a review pane shows of its followed read: the read's value, or while
 * a new set of ids reads for the first time, the last value the pane showed,
 * so the panes never blank. A read that failed shows nothing, never the
 * previous ids' answer.
 */
export const shownOf = <TValue>(
  state: Loaded<TValue, Fault>,
  kept: TValue | undefined,
): TValue | undefined => {
  if (state.status === "ready") return state.value;
  return state.status === "loading" ? kept : undefined;
};
