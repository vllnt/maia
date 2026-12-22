import { Duration, Effect } from "effect";

import type { CopyFailed } from "../../../../clipboard";

export {
  browserClipboard,
  Clipboard,
  CopyFailed,
  copyText,
} from "../../../../clipboard";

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
