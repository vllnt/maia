import { MAX_HOLD_TARGETS } from "@maiaos/protocol";
import { Cause, Duration, Effect, Exit, Ref, Schedule } from "effect";

import { UPDATE_HOLD_REASON } from "../../../hold/index.js";
import { RemoteInstallError } from "../step/index.js";

import {
  asDrainFailure,
  collectIds,
  type Confirmation,
  type DrainClient,
  drainFailure,
  PAGE,
  withCursor,
} from "./client.js";

const RETRY_DELAY = Duration.millis(200);

/** Every Project ID; a Node with more than one page fails the drain closed. */
export const projectIds = (client: DrainClient) =>
  client.listProjects({ limit: PAGE }, { messageId: "update-projects" }).pipe(
    Effect.mapError(asDrainFailure("The Node did not list its Projects.")),
    Effect.flatMap((result) =>
      result.nextCursor === undefined
        ? Effect.succeed(result.items.map((item) => item.id))
        : Effect.fail(drainFailure(`More than ${String(PAGE)} Projects.`)),
    ),
  );

const chunks = (ids: readonly string[]): readonly (readonly string[])[] =>
  Array.from({ length: Math.ceil(ids.length / MAX_HOLD_TARGETS) }, (_, index) =>
    ids.slice(index * MAX_HOLD_TARGETS, (index + 1) * MAX_HOLD_TARGETS),
  );

const withProof = <TBase extends object>(
  base: TBase,
  preview: Confirmation,
) => ({ ...base, inputDigest: preview.inputDigest, proof: preview.proof });

export type Held = {
  readonly commandId: string;
  readonly id: string;
  readonly revision: string;
};

/** Retries a transient failure twice; every drain command is idempotent by its command ID. */
const retried = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  effect.pipe(
    Effect.retry({ schedule: Schedule.spaced(RETRY_DELAY), times: 2 }),
  );

const placeInput = (commandId: string, ids: readonly string[]) => ({
  commandId,
  reason: UPDATE_HOLD_REASON,
  running: "keep" as const,
  targets: ids.map((id) => ({ id, kind: "project" as const })),
});

const holdNotConfirmed = () =>
  new RemoteInstallError({
    code: "step_failed",
    message: "The Node did not confirm the update hold.",
    remedy:
      "A hold may be active; maia hold list shows it and maia hold release lifts it.",
  });

const activeHoldIds = (client: DrainClient) =>
  collectIds((cursor) =>
    client.listHolds(
      { ...withCursor(cursor), limit: PAGE, state: "active" },
      { messageId: `update-holds-${cursor ?? "first"}` },
    ),
  );

const heldAs = (commandId: string, hold: Omit<Held, "commandId">): Held => ({
  commandId,
  id: hold.id,
  revision: hold.revision,
});

/**
 * Confirms the previewed placement, repeating the exact confirmation (same
 * command ID, digest and proof) after a transient failure. If every attempt
 * fails, the Node may have committed the hold and dropped the response, so
 * Maia searches the active holds for the preview's hold ID.
 */
const confirmPlace = (
  client: DrainClient,
  place: ReturnType<typeof placeInput>,
  preview: Confirmation & { readonly holdId: string },
): Effect.Effect<Held, RemoteInstallError> =>
  retried(
    client.confirmHoldPlace(withProof(place, preview), {
      messageId: `${place.commandId}-confirm`,
    }),
  ).pipe(
    Effect.map(({ hold }) => heldAs(place.commandId, hold)),
    Effect.catch(() =>
      activeHoldIds(client).pipe(
        Effect.filterOrFail(
          (active) => active.includes(preview.holdId),
          () => holdNotConfirmed(),
        ),
        Effect.map(() =>
          heldAs(place.commandId, { id: preview.holdId, revision: "1" }),
        ),
      ),
    ),
    Effect.mapError(holdNotConfirmed),
  );

/** Records a hold, or replaces its earlier record by ID. */
const record = (placed: Ref.Ref<readonly Held[]>, held: Held) =>
  Ref.update(placed, (current) => [
    ...current.filter((other) => other.id !== held.id),
    held,
  ]);

/**
 * Places one hold. The preview names the hold before anything commits, so
 * `placed` records it before the confirmation runs: an interrupt or a lost
 * answer after the Node committed still leaves it to the cleanup.
 */
const placeHold = (
  client: DrainClient,
  commandId: string,
  target: {
    readonly ids: readonly string[];
    readonly placed: Ref.Ref<readonly Held[]>;
  },
): Effect.Effect<void, RemoteInstallError> => {
  const place = placeInput(commandId, target.ids);
  return retried(
    client.previewHoldPlace(place, { messageId: `${commandId}-preview` }),
  ).pipe(
    Effect.mapError(holdNotConfirmed),
    Effect.tap((preview) =>
      record(
        target.placed,
        heldAs(commandId, { id: preview.holdId, revision: "1" }),
      ),
    ),
    Effect.flatMap((preview) => confirmPlace(client, place, preview)),
    Effect.flatMap((held) => record(target.placed, held)),
  );
};

/** Places one hold per chunk and records each in `placed` before it commits. */
export const placeAll = (
  client: DrainClient,
  target: { readonly base: string; readonly ids: readonly string[] },
  placed: Ref.Ref<readonly Held[]>,
) =>
  Effect.forEach(
    chunks(target.ids),
    (chunk, index) =>
      placeHold(client, `${target.base}-${String(index)}`, {
        ids: chunk,
        placed,
      }),
    { discard: true },
  );

const releaseOnce = (client: DrainClient, held: Held) => {
  const release = {
    commandId: `${held.commandId}-release`,
    expectedRevision: held.revision,
    holdId: held.id,
  };
  return retried(
    client.previewHoldRelease(release, {
      messageId: `${release.commandId}-preview`,
    }),
  ).pipe(
    Effect.flatMap((preview) =>
      retried(
        client.confirmHoldRelease(withProof(release, preview), {
          messageId: `${release.commandId}-confirm`,
        }),
      ),
    ),
  );
};

/**
 * Releases a hold, repeating the exact confirmation after a transient
 * failure. If the release still fails, a hold that no longer appears among the
 * active holds released, and the Node dropped the response.
 */
const releaseHold = (client: DrainClient, held: Held) =>
  releaseOnce(client, held).pipe(
    Effect.catch((error) =>
      activeHoldIds(client).pipe(
        Effect.mapError(() => error),
        Effect.filterOrFail(
          (active) => !active.includes(held.id),
          () => error,
        ),
      ),
    ),
  );

/** Releases what `placed` holds and returns the holds that stay active. */
export const releaseAll = (
  client: DrainClient,
  placed: Ref.Ref<readonly Held[]>,
) =>
  Ref.get(placed).pipe(
    Effect.flatMap((holds) =>
      Effect.forEach(holds, (held) =>
        releaseHold(client, held).pipe(
          Effect.match({
            onFailure: () => [held],
            onSuccess: (): readonly Held[] => [],
          }),
        ),
      ),
    ),
    Effect.map((left) => left.flat()),
  );

export const stuckHolds = (
  left: readonly Held[],
  outcome: Exit.Exit<void, RemoteInstallError>,
) =>
  new RemoteInstallError({
    code: "step_failed",
    ...(Exit.isFailure(outcome)
      ? { detail: Cause.pretty(outcome.cause).slice(0, 256) }
      : {}),
    message: `The update holds ${left.map((held) => held.id).join(", ")} are still active.`,
    remedy: "Release them with maia hold release; maia hold list shows them.",
  });
