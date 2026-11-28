import { Effect, Stream } from "effect";

/** Whether the page shows on screen now; a render without a document counts as shown. */
const isShown = (): boolean =>
  typeof document === "undefined" || document.visibilityState === "visible";

/** Each time the page appears or hides, as a stream; none without a document. */
export const visibilityChanges: Stream.Stream<Event> = Stream.suspend(() =>
  typeof document === "undefined"
    ? Stream.empty
    : Stream.fromEventListener(document, "visibilitychange"),
);

/** Each time the page comes back on screen: a `wake` for a live source, so a read runs at once. */
export const shownAgain: Stream.Stream<Event> = visibilityChanges.pipe(
  Stream.filter(isShown),
);

/**
 * Waits until the page is on screen: passes at once on a visible page, else
 * waits until the page appears again. A live source runs it before each read, so a hidden tab
 * sends the Node nothing.
 */
export const whenShown: Effect.Effect<void> = Effect.suspend(() =>
  isShown() ? Effect.void : Stream.runDrain(Stream.take(shownAgain, 1)),
);
