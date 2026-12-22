import { Effect, Stream } from "effect";

/** Whether the page shows on screen now; a render without a document counts as shown. */
export const isShown = (): boolean =>
  typeof document === "undefined" || document.visibilityState === "visible";

/** Each time the page appears or hides, as a stream; none without a document. */
export const visibilityChanges: Stream.Stream<Event> = Stream.suspend(() =>
  typeof document === "undefined"
    ? Stream.empty
    : Stream.fromEventListener(document, "visibilitychange"),
);

/** Each time the window regains focus; none without a window. It reaches for the window once a read runs, never during a render. */
export const windowFocus: Stream.Stream<Event> = Stream.suspend(() =>
  typeof window === "undefined"
    ? Stream.empty
    : Stream.fromEventListener(window, "focus"),
);

/** Each time the page comes back on screen: a `wake` for a live source, so a read runs at once. */
export const shownAgain: Stream.Stream<Event> = visibilityChanges.pipe(
  Stream.filter(isShown),
);

/**
 * Waits until the page is on screen: passes at once on a visible page, else
 * waits until the page appears again. A live source runs it before each read
 * a clock starts, so a hidden tab that nothing changes sends the Node nothing.
 */
export const whenShown: Effect.Effect<void> = Effect.suspend(() =>
  isShown() ? Effect.void : Stream.runDrain(Stream.take(shownAgain, 1)),
);
