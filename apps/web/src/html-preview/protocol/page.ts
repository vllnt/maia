import { Context, Effect, Layer, Option, Stream } from "effect";

import { WINDOW_PATH } from "./policy";
import type { Posted } from "./protocol";

/** A window a preview may post to: the frame's, a tab it opened, or its opener. */
export type Target = {
  readonly postMessage: (message: unknown, targetOrigin: string) => void;
};

/** The frame element, as far as a preview reads it: its window, once it has one. */
export type FrameElement = { readonly contentWindow: null | Target };

/** The page a preview lives on: the messages it hears, its origin and the windows around it. */
export class PreviewPage extends Context.Service<
  PreviewPage,
  {
    /** Every `message` event of the page, from whoever posted it. */
    readonly events: Stream.Stream<Posted>;
    /** Opens the preview page in a new tab; nothing when the host opens none. */
    readonly open: Effect.Effect<Option.Option<Target>>;
    /** The window that opened this page, when one did. */
    readonly opener: Effect.Effect<Option.Option<Target>>;
    readonly origin: Effect.Effect<string>;
  }
>()("@maiaos/web/HtmlPreviewPage") {}

const isTarget = (value: unknown): value is Target =>
  typeof value === "object" &&
  value !== null &&
  "postMessage" in value &&
  typeof value.postMessage === "function";

const windowOf = (opened: unknown): Option.Option<Target> =>
  isTarget(opened) ? Option.some(opened) : Option.none();

/**
 * The browser's page. A new tab is the app's own preview page by its path,
 * never a `blob:` or `data:` address: such an address would run on the app's
 * origin, next to its storage.
 */
export const browserPreviewPage = Layer.succeed(PreviewPage, {
  events: Stream.fromEventListener<MessageEvent<unknown>>(
    globalThis,
    "message",
  ),
  open: Effect.sync(() => windowOf(globalThis.open(WINDOW_PATH, "_blank"))),
  opener: Effect.sync(() => {
    const opener: unknown = globalThis.opener;
    return opener === globalThis.self ? Option.none() : windowOf(opener);
  }),
  origin: Effect.sync(() => globalThis.location.origin),
});
