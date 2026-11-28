import { Context, Effect, Layer, Stream } from "effect";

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
    Effect.sync(() => {
      const element = globalThis.document.querySelector<HTMLElement>(
        `#${globalThis.CSS.escape(elementId)}`,
      );
      element?.scrollIntoView({ block: "center" });
      element?.focus({ preventScroll: true });
    }),
}));

const PREFIX = "m-";

/** The element id that names a message on its page: `m-<message id>`. */
export const anchorOf = (messageId: string) => `${PREFIX}${messageId}`;

/** The element id a hash names when it names a message; absent otherwise. */
export const anchoredOf = (hash: string): string | undefined => {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  return id.startsWith(PREFIX) && id.length > PREFIX.length ? id : undefined;
};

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
