import { Context, Data, Effect, Layer } from "effect";

/** The browser refused the copy: no clipboard, no permission or no secure context. */
export class CopyFailed extends Data.TaggedError("CopyFailed")<{
  readonly cause: unknown;
}> {}

/** The system clipboard, as the page writes to it. */
export class Clipboard extends Context.Service<
  Clipboard,
  { readonly write: (text: string) => Effect.Effect<void, CopyFailed> }
>()("@maiaos/web/Clipboard") {}

/** The browser's clipboard; its Promise stays inside this layer. */
export const browserClipboard = Layer.sync(Clipboard, () => ({
  write: (text: string) =>
    Effect.tryPromise({
      catch: (cause) => new CopyFailed({ cause }),
      try: () => globalThis.navigator.clipboard.writeText(text),
    }),
}));

/** Puts text on the clipboard. */
export const copyText = (text: string) =>
  Effect.gen(function* () {
    const clipboard = yield* Clipboard;
    yield* clipboard.write(text);
  });
