import { Stream } from "effect";

/**
 * Each time a page comes back from the page cache (`pageshow` with
 * `persisted`, after Back or Forward): the page runs on with the state it
 * had, but the browser or the shell's page release closed the streams it
 * held while it slept. A first load's `pageshow` is not one.
 */
export const restoresOf = (target: EventTarget): Stream.Stream<unknown> =>
  Stream.fromEventListener<PageTransitionEvent>(target, "pageshow").pipe(
    Stream.filter((event) => event.persisted),
  );

/** This window's restores from the page cache; none without a window. */
export const pageRestores: Stream.Stream<unknown> = Stream.suspend(() =>
  typeof window === "undefined" ? Stream.empty : restoresOf(window),
);

/** Whether `target`'s page shows on screen: now, then at each `visibilitychange`. */
const shownOf = (
  target: EventTarget & { readonly visibilityState: string },
): Stream.Stream<boolean> => {
  const now = () => target.visibilityState === "visible";
  return Stream.concat(
    Stream.sync(now),
    Stream.fromEventListener(target, "visibilitychange").pipe(Stream.map(now)),
  );
};

/** Whether this page shows on screen; always shown without a document. */
export const pageShown: Stream.Stream<boolean> = Stream.suspend(() =>
  typeof document === "undefined"
    ? Stream.concat(Stream.make(true), Stream.never)
    : shownOf(document),
);

/**
 * `open` at once, and fresh again at each restore from the page cache: the
 * restore ends what was open, delivering or not, and opens one new
 * subscription, so a restored page holds one per stream, never none or two.
 */
export const eachVisit = <TValue>(
  restored: Stream.Stream<unknown>,
  open: Stream.Stream<TValue>,
): Stream.Stream<TValue> =>
  Stream.concat(Stream.make(true), restored).pipe(Stream.switchMap(() => open));
