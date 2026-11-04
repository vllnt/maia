import type { DatabaseSync } from "node:sqlite";

import { Clock, Duration, Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { fenceOf } from "./fence.js";
import { ingestHook, type IngestStore } from "./ingest.js";
import {
  backoffMilliseconds,
  claimDue,
  type Claimed,
  countInFlight,
  isHookActive,
  listActiveHooks,
  recoverInFlight,
  settleDelivery,
  trimExpiredSettled,
} from "./queue.js";
import { sendDelivery, type SendServices } from "./send.js";

/** Sends at once, across all hooks. */
export const MAX_IN_FLIGHT = 8;
const POLL_INTERVAL = Duration.seconds(1);

export type WebhookEngineInput = {
  readonly database: DatabaseSync;
  readonly pollInterval?: Duration.Duration;
  readonly random?: () => number;
  /** Built for each send, so the policy and secrets are current. */
  readonly services: Effect.Effect<SendServices>;
  readonly store: IngestStore;
};

const warn = (event: string) => Effect.logWarning(event);

const runClaimed = (input: WebhookEngineInput, claimed: Claimed) =>
  Effect.gen(function* () {
    const services = yield* input.services;
    const started = yield* Clock.currentTimeMillis;
    // Checked inside the fence: a removal that commits later interrupts this send.
    const current = yield* input.store.atLock((database) =>
      isHookActive(database, claimed.webhookId),
    );
    if (!current) return;
    const fence = fenceOf(input.database);
    const tracked: SendServices = {
      ...services,
      fetch: (allowPrivate) =>
        fence.track(claimed.webhookId, services.fetch(allowPrivate)),
    };
    const settlement = yield* sendDelivery(tracked, claimed, started);
    const random = input.random ?? Math.random;
    yield* input.store.atLock((database, now) => {
      settleDelivery(database, {
        claimed,
        delayMilliseconds: backoffMilliseconds(claimed.attempts, random),
        now,
        settlement,
      });
    });
  }).pipe(Effect.catch(() => warn("maia.webhooks.settle_failed")));

const sendDue = (
  input: WebhookEngineInput,
): Effect.Effect<void, NodeRuntimeError, Scope.Scope> =>
  Effect.gen(function* () {
    const claimed = yield* input.store.atLock((database, now) =>
      claimDue(database, {
        // A removal deletes the hook's rows while its sockets may stay open: count both.
        limit: Math.max(
          0,
          MAX_IN_FLIGHT -
            Math.max(
              countInFlight(database),
              fenceOf(input.database).openConnections(),
            ),
        ),
        now,
      }),
    );
    yield* Effect.forEach(
      claimed,
      (item) =>
        Effect.forkScoped(
          fenceOf(input.database).guard(
            item.webhookId,
            runClaimed(input, item),
          ),
        ),
      { discard: true },
    );
  });

/** One pass: ingest each hook's new events, then admit what is due, up to the bound. */
export const runWebhookTick = (
  input: WebhookEngineInput,
): Effect.Effect<void, NodeRuntimeError, Scope.Scope> =>
  Effect.gen(function* () {
    yield* input.store.atLock(trimExpiredSettled);
    yield* Effect.forEach(
      listActiveHooks(input.database),
      (hook) =>
        ingestHook(input.store, hook).pipe(
          Effect.catch(() => warn("maia.webhooks.ingest_failed")),
        ),
      { discard: true },
    );
    yield* sendDue(input);
  });

/**
 * Starts delivery for the life of the scope. Sends that were in flight when
 * the last run ended become due again with their attempts kept.
 */
export const startWebhookEngine = (
  input: WebhookEngineInput,
): Effect.Effect<void, NodeRuntimeError, Scope.Scope> =>
  Effect.gen(function* () {
    yield* input.store.atLock((database, now) =>
      recoverInFlight(database, now),
    );
    yield* Effect.forkScoped(
      runWebhookTick(input).pipe(
        Effect.catch(() => warn("maia.webhooks.tick_failed")),
        Effect.andThen(Effect.sleep(input.pollInterval ?? POLL_INTERVAL)),
        Effect.forever,
      ),
    );
  });
