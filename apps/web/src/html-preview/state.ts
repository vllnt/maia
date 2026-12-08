import { clampHeight } from "./protocol";

/**
 * What a preview frame shows: nothing yet, the page at the height it reports
 * (none before its first report), that this host runs no frame, or that the
 * page left the preview. `loaded` says the frame element loaded its document.
 */
export type FrameState =
  | {
      readonly height?: number;
      readonly kind: "live";
      readonly loaded?: true;
    }
  | { readonly kind: "left" }
  | { readonly kind: "loading"; readonly loaded?: true }
  | { readonly kind: "unavailable"; readonly loaded?: true };

/**
 * What happens to a frame: its script answered, it reported a height, its
 * time to answer ran out, the frame element loaded a document, or its script
 * said the page tried to leave.
 */
export type FrameEvent =
  | { readonly height: number; readonly kind: "height" }
  | { readonly kind: "expired" }
  | { readonly kind: "left" }
  | { readonly kind: "loaded" }
  | { readonly kind: "ready" };

export const LOADING: FrameState = { kind: "loading" };

const LEFT: FrameState = { kind: "left" };

/**
 * The frame's next state. A frame that answers is live, even after the
 * deadline called it unavailable; the deadline ends a frame that never
 * answered and no other; and a height counts once the frame is live, inside
 * the least and the cap, so nothing a document reports can size the page
 * around it.
 *
 * The frame element loads the app's frame document once and that document
 * never loads another, so a second load means another document took the
 * frame: the page left. So does the frame's own word that its page tried to
 * go elsewhere. A frame that left stays left, whatever arrives next.
 */
export const frameReducer = (
  state: FrameState,
  event: FrameEvent,
): FrameState => {
  if (state.kind === "left") return state;
  switch (event.kind) {
    case "expired":
      return state.kind === "loading"
        ? { ...state, kind: "unavailable" }
        : state;
    case "height": {
      const height = clampHeight(event.height);
      return state.kind !== "live" || state.height === height
        ? state
        : { ...state, height };
    }
    case "left":
      return LEFT;
    case "loaded":
      return state.loaded === true ? LEFT : { ...state, loaded: true };
    case "ready":
      return state.kind === "live" ? state : { ...state, kind: "live" };
  }
};
