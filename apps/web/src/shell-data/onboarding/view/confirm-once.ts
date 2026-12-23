import { Effect } from "effect";

import type { Connection, WriteFailure } from "../../../connection";
import type { Command, ConfirmLatch } from "../../../host";

/** One onboarding step's two commands, and the latch its next preview opens. */
export type ConfirmStep<TPreview, TReceipt> = {
  readonly confirm: Command<TReceipt>;
  readonly latch: ConfirmLatch;
  readonly preview: Command<TPreview>;
};

/**
 * Confirms the step's preview, once per preview. The state the press reads
 * is the render's, and the preview stays done while the confirmation runs,
 * so two presses before the next render both see it; the latch lets one
 * through until the person previews again. A refused or unanswered
 * confirmation lets its own pass through again, since the step keeps its
 * Confirm button and the same command id makes the retry safe; once the
 * person previewed again, its late failure lets nothing through.
 *
 * @param step - the step's commands and latch.
 * @param program - the confirmation of the preview's value.
 * @param onDone - what the screen does with the receipt.
 * @example
 * confirmOnce({ confirm, latch: latch.current, preview }, confirmAccounts, refresh);
 */
export const confirmOnce = <TPreview, TReceipt>(
  step: ConfirmStep<TPreview, TReceipt>,
  program: (
    value: TPreview,
  ) => Effect.Effect<TReceipt, WriteFailure, Connection>,
  onDone: () => void,
): void => {
  const { confirm, latch, preview } = step;
  if (preview.state.status !== "done") return;
  const reopen = latch.pass();
  if (reopen === undefined) return;
  confirm.run(
    program(preview.state.value).pipe(
      Effect.tapError(() => Effect.sync(reopen)),
    ),
    onDone,
  );
};

/**
 * Asks the Node for the step's preview again. It opens the latch, so the
 * confirmation of the new preview goes through even when the person
 * confirmed the one before, and drops the last confirmation's words.
 *
 * @param step - the step's commands and latch.
 * @param program - the preview.
 * @param onPreviewed - what the screen does once the preview came.
 * @example
 * previewAgain({ confirm, latch: latch.current, preview }, previewAccounts);
 */
export const previewAgain = <TPreview, TReceipt>(
  step: ConfirmStep<TPreview, TReceipt>,
  program: Effect.Effect<TPreview, WriteFailure, Connection>,
  onPreviewed?: () => void,
): void => {
  step.latch.open();
  step.confirm.reset();
  step.preview.run(program, onPreviewed);
};
