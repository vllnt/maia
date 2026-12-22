import { Context, Effect, Layer, Schedule, Stream } from "effect";

import { copyText } from "./clipboard";

/** The page's address and the message its hash names. */
export class PageAnchor extends Context.Service<
  PageAnchor,
  {
    /** The page's hash now, then on every change. */
    readonly changes: Stream.Stream<string>;
    readonly href: Effect.Effect<string>;
    /** Brings the element with this id into view and focuses it; no element, nothing. */
    readonly reveal: (elementId: string) => Effect.Effect<void>;
  }
>()("@maiaos/web/PageAnchor") {}

const hashNow = () => globalThis.location.hash;

/**
 * A windowed transcript renders the message a new hash names once the hash
 * reaches it, a frame or two after this sees the hash: reveal looks again
 * for about half a second before it gives up.
 */
const REVEAL_SCHEDULE = Schedule.spaced("50 millis");
const REVEAL_TRIES = 10;

/** The browser's location and document. */
export const browserPageAnchor = Layer.sync(PageAnchor, () => ({
  changes: Stream.concat(
    Stream.fromEffect(Effect.sync(hashNow)),
    Stream.fromEventListener(globalThis, "hashchange").pipe(
      Stream.map(hashNow),
    ),
  ),
  href: Effect.sync(() => globalThis.location.href),
  reveal: (elementId: string) =>
    Effect.sync(() =>
      globalThis.document.querySelector<HTMLElement>(
        `#${globalThis.CSS.escape(elementId)}`,
      ),
    ).pipe(
      Effect.flatMap((element) =>
        element === null ? Effect.fail("absent") : Effect.succeed(element),
      ),
      Effect.retry({ schedule: REVEAL_SCHEDULE, times: REVEAL_TRIES }),
      Effect.map((element) => {
        element.scrollIntoView({ block: "center" });
        element.focus({ preventScroll: true });
      }),
      Effect.ignore,
    ),
}));

const PREFIX = "m-";

/** The element id that names a message on its page: `m-<message id>`. */
export const anchorOf = (messageId: string) => `${PREFIX}${messageId}`;

/** The element id a hash names when it names a message; absent otherwise. */
export const anchoredOf = (hash: string): string | undefined => {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  return id.startsWith(PREFIX) && id.length > PREFIX.length ? id : undefined;
};

/** The message id a hash names; absent when it names none. */
export const anchoredMessageOf = (hash: string): string | undefined =>
  anchoredOf(hash)?.slice(PREFIX.length);

/** Each message id the page's hash names, now and on every change: absent when it names none. */
export const followAnchoredMessage = (
  report: (messageId: string | undefined) => void,
) =>
  Effect.gen(function* () {
    const { changes } = yield* PageAnchor;
    yield* Stream.runForEach(changes, (hash) =>
      Effect.sync(() => {
        report(anchoredMessageOf(hash));
      }),
    );
  });

/** The page's address with the message's hash in place of any other. */
export const permalinkOf = (pageHref: string, messageId: string) => {
  const hash = pageHref.indexOf("#");
  const base = hash === -1 ? pageHref : pageHref.slice(0, hash);
  return `${base}#${anchorOf(messageId)}`;
};

/** Copies the link to one message of the page the person is on. */
export const copyPermalink = (messageId: string) =>
  Effect.gen(function* () {
    const anchor = yield* PageAnchor;
    const href = yield* anchor.href;
    yield* copyText(permalinkOf(href, messageId));
  });

/** Opens the page on the message its hash names, now and on every change, until stopped. */
export const followAnchors = Effect.gen(function* () {
  const { changes, reveal } = yield* PageAnchor;
  yield* Stream.runForEach(changes, (hash) => {
    const id = anchoredOf(hash);
    return id === undefined ? Effect.void : reveal(id);
  });
});
