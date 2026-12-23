import { createSessions, type SessionCreationPlan } from "@maiaos/sdk";
import { type Cause, Clock, Effect, Fiber, Queue, Ref, Stream } from "effect";

import {
  type CockpitClient,
  type CockpitError,
  toCockpitError,
} from "../client/index.js";

import { canonical, previewDigest } from "./digest.js";
import type {
  CreationDraft,
  CreationOutcome,
  CreationPreview,
} from "./model.js";
import {
  invalid,
  previewCreation,
  randomNewId,
  sessionTemplate,
} from "./preview.js";

export type CreationReport = (
  outcomes: readonly CreationOutcome[],
) => Effect.Effect<void>;

export type SessionCreation = {
  /**
   * Runs a confirmed preview once. The binding must name this preview and
   * its digest, before it expires; the client refuses a second confirmation.
   */
  readonly confirm: (
    preview: CreationPreview,
    binding: { readonly digest: string; readonly previewId: string },
    report: CreationReport,
  ) => Effect.Effect<readonly CreationOutcome[], CockpitError>;
  readonly preview: (
    draft: CreationDraft,
  ) => Effect.Effect<CreationPreview, CockpitError>;
  /**
   * Replays the items that have not settled, with the same command IDs and
   * request bodies, so the Node returns the original results instead of
   * creating new Sessions.
   */
  readonly retry: (
    preview: CreationPreview,
    outcomes: readonly CreationOutcome[],
    report: CreationReport,
  ) => Effect.Effect<readonly CreationOutcome[], CockpitError>;
};

const planOf = (preview: CreationPreview): SessionCreationPlan => ({
  items: preview.items,
  refusals: preview.refusals,
  session: sessionTemplate(preview),
  workspaceId: preview.workspaceId,
});

/**
 * The SDK runs the batch: create, start, wait until running, first turn.
 * Its progress callbacks pass through a queue to `report`, in order.
 */
type Batch = {
  readonly client: CockpitClient;
  readonly preview: CreationPreview;
  /** The outcomes of an earlier run, for a retry. */
  readonly previous?: readonly CreationOutcome[];
  readonly report: CreationReport;
};

const runBatch = ({
  client,
  preview,
  previous,
  report,
}: Batch): Effect.Effect<readonly CreationOutcome[], CockpitError> =>
  Effect.gen(function* () {
    const progress = yield* Queue.unbounded<
      readonly CreationOutcome[],
      Cause.Done
    >();
    const reporter = yield* Effect.forkChild(
      Stream.runForEach(Stream.fromQueue(progress), report),
    );
    const newId = yield* randomNewId;
    const outcomes = yield* Effect.tryPromise({
      catch: (error) => toCockpitError("session.create", error),
      try: (signal) =>
        createSessions(client, planOf(preview), {
          newId,
          onProgress: (next) => {
            Queue.offerUnsafe(progress, next);
          },
          ...(previous === undefined ? {} : { previous }),
          signal,
        }),
    }).pipe(Effect.ensuring(Queue.end(progress)));
    yield* Fiber.join(reporter);
    return outcomes;
  });

const checkBinding = (
  preview: CreationPreview,
  binding: { readonly digest: string; readonly previewId: string },
  now: number,
): CockpitError | undefined => {
  const { digest, expiresAt, previewId, ...rest } = preview;
  if (
    binding.previewId !== previewId ||
    binding.digest !== digest ||
    previewDigest(canonical({ ...rest, expiresAt, previewId })) !== digest
  )
    return invalid("The confirmation does not match this preview.");
  return now > expiresAt
    ? invalid("This preview expired; prepare a new one.")
    : undefined;
};

const confirmOnce =
  (client: CockpitClient, confirmed: Ref.Ref<ReadonlySet<string>>) =>
  (
    preview: CreationPreview,
    binding: { readonly digest: string; readonly previewId: string },
    report: CreationReport,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const mismatch = checkBinding(preview, binding, now);
      if (mismatch !== undefined) return yield* mismatch;
      const first = yield* Ref.modify(confirmed, (ids) => [
        !ids.has(preview.previewId),
        new Set([...ids, preview.previewId]),
      ]);
      if (!first) return yield* invalid("This preview was already confirmed.");
      return yield* runBatch({ client, preview, report });
    });

/**
 * Single and bulk Session creation over the SDK's batch: a bounded preview
 * a person confirms once, then per-item outcomes and an exact retry.
 */
export const makeSessionCreation = (
  client: CockpitClient,
): Effect.Effect<SessionCreation> =>
  Effect.map(Ref.make<ReadonlySet<string>>(new Set()), (confirmed) => ({
    confirm: confirmOnce(client, confirmed),
    preview: (draft) => previewCreation(client, draft),
    retry: (preview, outcomes, report) =>
      Effect.gen(function* () {
        if (!(yield* Ref.get(confirmed)).has(preview.previewId))
          return yield* invalid("Confirm this preview before retrying it.");
        return yield* runBatch({
          client,
          preview,
          previous: outcomes,
          report,
        });
      }),
  }));

export {
  MAX_SESSION_CREATION_TASKS as MAX_CREATION_BATCH,
  MAX_TURN_INPUT_BYTES as MAX_TASK_BYTES,
} from "@maiaos/sdk";
