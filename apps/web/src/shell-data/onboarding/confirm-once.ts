import { Effect } from "effect";

import type { Connection, WriteFailure } from "../../connection";
import type { Command, ConfirmLatch } from "../../host";

/** One onboarding step's two commands, and the latch its next preview opens. */
export type ConfirmStep<TPreview, TReceipt> = {
  readonly confirm: Command<TReceipt>;
  readonly latch: ConfirmLatch;
  readonly preview: Command<TPreview>;
};

/**
 * The press that confirms the step's preview, once per preview. The state
 * the press reads is the render's, and the preview stays done while the
 * confirmation runs, so two presses before the next render both see it;
 * the latch lets one through until the person previews again. A refused or
 * unanswered confirmation opens the latch again, since the step keeps its
 * Confirm button and the same command id makes the retry safe.
 *
 * @param step - the step's commands and latch.
 * @param program - the confirmation of the preview's value.
 * @param onDone - what the screen does with the receipt.
 * @returns the press.
 * @example
 * const onConfirm = confirmOnce(step, confirmAccounts, refresh);
 */
export const confirmOnce =
  <TPreview, TReceipt>(
    step: ConfirmStep<TPreview, TReceipt>,
    program: (
      value: TPreview,
    ) => Effect.Effect<TReceipt, WriteFailure, Connection>,
    onDone: () => void,
  ) =>
  (): void => {
    const { confirm, latch, preview } = step;
    if (preview.state.status !== "done" || !latch.pass()) return;
    confirm.run(
      program(preview.state.value).pipe(
        Effect.tapError(() => Effect.sync(latch.open)),
      ),
      onDone,
    );
  };
