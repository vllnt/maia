import type { ConversationRef } from "../../lookup";

/**
 * Where the focus lands when a conversation opens. A New Session draft
 * exists for the person to type in, so its composer takes the focus. Every other
 * conversation focuses itself, so the frame's single keys (`G I`, `N`)
 * still act: a Session's transcript reads empty until the Node answers, and
 * a composer focused in that moment typed "gi" into the draft.
 */
export const openFocusOf = (
  kind: ConversationRef["kind"],
): "composer" | "conversation" =>
  kind === "new" ? "composer" : "conversation";

/**
 * What `mayTakeFocus` reads of the focused element: its page's body. A DOM
 * `Node` fits, since its page may be absent.
 */
export type FocusTarget = {
  readonly ownerDocument: null | { readonly body: unknown };
};

/** What `mayTakeFocus` reads of the centre: whether it holds an element, as the DOM's `contains` answers. */
export type FocusCentre = {
  contains(node: FocusTarget | null): boolean;
};

/**
 * Whether opening a conversation may move the focus: from nowhere (the page
 * body) or from inside the centre, and from nowhere else. A person walking the Sessions panel
 * or the rail with the keyboard keeps their place there.
 */
export const mayTakeFocus = (
  active: FocusTarget | null,
  centre: FocusCentre | null,
): boolean =>
  active === null ||
  active === active.ownerDocument?.body ||
  (centre?.contains(active) ?? false);
