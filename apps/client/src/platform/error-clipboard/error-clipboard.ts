import { Context, Data, Effect, Layer } from "effect";

export class ClipboardUnavailable extends Data.TaggedError(
  "ClipboardUnavailable",
) {}

export class ErrorClipboard extends Context.Service<
  ErrorClipboard,
  {
    readonly writeText: (
      text: string,
    ) => Effect.Effect<void, ClipboardUnavailable>;
  }
>()("maia/client/ErrorClipboard") {}

// Resolve the host capability on activation; native hosts without it fail closed.
export const browserErrorClipboardLayer = Layer.succeed(ErrorClipboard, {
  writeText: (text) =>
    Effect.tryPromise({
      catch: () => new ClipboardUnavailable(),
      try: () => {
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText)
          throw new ClipboardUnavailable();
        return navigator.clipboard.writeText(text);
      },
    }),
});

export const copyDisplayedError = (text: string) =>
  Effect.gen(function* () {
    const clipboard = yield* ErrorClipboard;
    yield* clipboard.writeText(text);
    return "Copied" as const;
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        "Could not copy. Select the error text and copy it manually." as const,
      ),
    ),
  );
