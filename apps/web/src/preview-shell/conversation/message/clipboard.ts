import { Context, Data, Duration, Effect, Layer } from "effect";

/** The browser refused the copy: no clipboard, no permission or no secure context. */
export class CopyFailed extends Data.TaggedError("CopyFailed")<{
  readonly cause: unknown;
}> {}

/** The system clipboard, as the message actions write to it. */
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

/** What a copy control shows: which control asked and whether it worked. */
export type CopyState = {
  readonly key: string;
  readonly ok: boolean;
};

/** How long "Copied" stays on the control. */
export const COPY_SHOWN = Duration.millis(1500);

/**
 * Runs a copy with optimistic feedback: "Copied" shows at once, turns into
 * "Copy failed" if the clipboard refuses, and clears after a moment, also
 * when a newer copy stops this one.
 */
export const copyWithFeedback = <TRequirements>(
  key: string,
  program: Effect.Effect<void, CopyFailed, TRequirements>,
  setShown: (state: CopyState | undefined) => void,
) =>
  Effect.sync(() => {
    setShown({ key, ok: true });
  }).pipe(
    Effect.andThen(program),
    Effect.catch(() =>
      Effect.sync(() => {
        setShown({ key, ok: false });
      }),
    ),
    Effect.andThen(Effect.sleep(COPY_SHOWN)),
    Effect.ensuring(
      Effect.sync(() => {
        setShown(undefined);
      }),
    ),
  );
