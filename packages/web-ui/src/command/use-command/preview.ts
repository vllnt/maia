import { Effect } from "effect";

import {
  type Attempt,
  beginCommand,
  type CommandCall,
  type Failed,
  failed,
  settle,
} from "../command/index.js";

/** The two SDK calls of a preview-then-confirm operation. */
export type PreviewConfirmRun<TInput, TPreview, TReceipt> = {
  /** Sends the confirmation with what the preview returned, such as its digest and proof; the same command ID as the preview. */
  readonly confirm: (
    input: TInput,
    preview: TPreview,
    call: CommandCall,
  ) => Promise<TReceipt>;
  /** Asks the Node what the command will do. */
  readonly preview: (input: TInput, call: CommandCall) => Promise<TPreview>;
};

/**
 * Where a preview-then-confirm command is. `failed` says which `stage` did
 * not complete. Its `preview` is present when a retry can still confirm it,
 * which is after a confirmation the Node did not answer.
 */
export type PreviewConfirmState<TPreview, TReceipt> =
  | (Failed & {
      readonly preview?: TPreview;
      readonly stage: "confirm" | "preview";
    })
  | { readonly preview: TPreview; readonly status: "confirming" }
  | { readonly preview: TPreview; readonly status: "previewed" }
  | { readonly receipt: TReceipt; readonly status: "done" }
  | { readonly status: "idle" }
  | { readonly status: "previewing" };

/** What the next request of the command needs: the preview to confirm, or none yet. */
export type Held<TInput, TPreview> =
  | {
      readonly attempt: Attempt<TInput>;
      readonly preview: TPreview;
      readonly stage: "confirm";
    }
  | { readonly attempt: Attempt<TInput>; readonly stage: "preview" };

/** The state after a request, and what the next request needs; `held` is absent when none is due. */
export type Transition<TInput, TPreview, TReceipt> = {
  readonly held?: Held<TInput, TPreview>;
  readonly state: PreviewConfirmState<TPreview, TReceipt>;
};

/** A new command's first request, the preview, under a fresh command ID. */
export const beginPreview = <TInput, TPreview>(
  input: TInput,
): Effect.Effect<Held<TInput, TPreview>> =>
  Effect.map(beginCommand(input), (attempt) => ({
    attempt,
    stage: "preview",
  }));

const pending = <TInput, TPreview, TReceipt>(
  held: Held<TInput, TPreview>,
): PreviewConfirmState<TPreview, TReceipt> =>
  held.stage === "preview"
    ? { status: "previewing" }
    : { preview: held.preview, status: "confirming" };

const previewed = <TInput, TPreview, TReceipt>(
  run: PreviewConfirmRun<TInput, TPreview, TReceipt>,
  attempt: Attempt<TInput>,
): Effect.Effect<Transition<TInput, TPreview, TReceipt>> =>
  Effect.map(
    settle(attempt.commandId, (call) => run.preview(attempt.input, call)),
    (outcome) =>
      outcome.ok
        ? {
            held: { attempt, preview: outcome.value, stage: "confirm" },
            state: { preview: outcome.value, status: "previewed" },
          }
        : {
            held: { attempt, stage: "preview" },
            state: { ...failed(outcome.failure), stage: "preview" },
          },
  );

const confirmed = <TInput, TPreview, TReceipt>(
  run: PreviewConfirmRun<TInput, TPreview, TReceipt>,
  attempt: Attempt<TInput>,
  preview: TPreview,
): Effect.Effect<Transition<TInput, TPreview, TReceipt>> =>
  Effect.map(
    settle(attempt.commandId, (call) =>
      run.confirm(attempt.input, preview, call),
    ),
    (outcome) => {
      if (outcome.ok)
        return { state: { receipt: outcome.value, status: "done" } };
      const failure = { ...failed(outcome.failure), stage: "confirm" } as const;
      // An unanswered confirmation alone may have left the preview unspent.
      return outcome.failure.reason === "offline"
        ? {
            held: { attempt, preview, stage: "confirm" },
            state: { ...failure, preview },
          }
        : { held: { attempt, stage: "preview" }, state: failure };
    },
  );

const proceed = <TInput, TPreview, TReceipt>(
  run: PreviewConfirmRun<TInput, TPreview, TReceipt>,
  held: Held<TInput, TPreview>,
): Effect.Effect<Transition<TInput, TPreview, TReceipt>> =>
  held.stage === "preview"
    ? previewed(run, held.attempt)
    : confirmed(run, held.attempt, held.preview);

/**
 * Sends the request `held` names, once, and reports each change to `publish`:
 * the state in flight, then the state after the request. It does not fail.
 */
export const advance = <TInput, TPreview, TReceipt>(
  run: PreviewConfirmRun<TInput, TPreview, TReceipt>,
  held: Held<TInput, TPreview>,
  publish: (transition: Transition<TInput, TPreview, TReceipt>) => void,
): Effect.Effect<void> =>
  Effect.sync(() => {
    publish({ held, state: pending(held) });
  }).pipe(
    Effect.flatMap(() => proceed(run, held)),
    Effect.flatMap((transition) =>
      Effect.sync(() => {
        publish(transition);
      }),
    ),
  );
