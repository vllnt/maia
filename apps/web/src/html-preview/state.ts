import { clampHeight } from "./protocol";

/**
 * What a preview frame shows: nothing yet, the document at the height it
 * reports (none before its first report), or that this host runs no frame.
 */
export type FrameState =
  | { readonly height?: number; readonly kind: "live" }
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable" };

/** What happens to a frame: its script answered, it reported a height, or its time to answer ran out. */
export type FrameEvent =
  | { readonly height: number; readonly kind: "height" }
  | { readonly kind: "expired" }
  | { readonly kind: "ready" };

export const LOADING: FrameState = { kind: "loading" };

/**
 * The frame's next state. A frame that answers is live, even after the
 * deadline called it unavailable; the deadline ends a frame that never
 * answered and no other; and a height counts once the frame is live, inside
 * the least and the cap, so nothing a document reports can size the page
 * around it.
 */
export const frameReducer = (
  state: FrameState,
  event: FrameEvent,
): FrameState => {
  switch (event.kind) {
    case "expired":
      return state.kind === "loading" ? { kind: "unavailable" } : state;
    case "height": {
      const height = clampHeight(event.height);
      return state.kind !== "live" || state.height === height
        ? state
        : { height, kind: "live" };
    }
    case "ready":
      return state.kind === "live" ? state : { kind: "live" };
  }
};
