import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  isPrivateAddress,
  MAX_ROUTINE_TRIGGER_BODY_BYTES,
  type RoutineTrigger,
  type RoutineTriggerCall,
  type RoutineTriggerCallOutcome,
} from "@maiaos/protocol";
import { Effect, Option, Redacted, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type SecretStoreService,
  triggerSecretRef,
} from "../../secret-store/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  type StoreConnection,
  storeConnection,
} from "../../storage/transaction/index.js";
import { verifyBody } from "../../webhooks/index.js";

import { recordRequestedFire } from "./fires.js";
import { hash } from "./proof.js";
import { readRoutine } from "./record.js";
import { findTrigger } from "./trigger.js";

/** The ingress keeps the digest of an authenticated call's signature, never the signature. */
export type RecordedTriggerCall = Pick<
  RoutineTriggerCall,
  "body" | "idempotencyKey" | "triggerId"
> & { readonly signatureDigest: string };

const RATE_WINDOW_MILLISECONDS = 60_000;
/** Replay and dedupe keys outlive any signed timestamp, which expires after 10 minutes. */
const CALL_RETENTION_MILLISECONDS = 24 * 60 * 60_000;
const IDEMPOTENCY_KEY = /^[\w.:-]{1,128}$/u;

/** One text for every authentication refusal, so a caller never learns which check failed. */
const refused = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The trigger call was refused.",
  );

const outsideIngress = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Signed triggers take calls from loopback or the private network alone.",
  );

/** The peers the private-network listener admits (D-230), loopback included; anything else fails closed. */
export const isTriggerPeer = (peer: string): boolean => isPrivateAddress(peer);

const digestOf = (signature: string): string =>
  createHash("sha256").update(signature).digest("hex");

const decodeDocument = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const valueAt = (document: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (current, key) =>
        isRecord(current) && Object.hasOwn(current, key)
          ? current[key]
          : undefined,
      document,
    );

/** A trigger with no filter takes any body; with filters, the body is a JSON document and every filter matches it. */
export const passesFilters = (
  trigger: Pick<RoutineTrigger, "filters">,
  body: Uint8Array,
): boolean => {
  if (trigger.filters.length === 0) return true;
  const document = decodeDocument(Buffer.from(body).toString("utf8"));
  return (
    Option.isSome(document) &&
    trigger.filters.every(
      ({ equals, path }) => valueAt(document.value, path) === equals,
    )
  );
};

const priorByKey = (
  store: StoreConnection,
  triggerId: string,
  key: string,
): RoutineTriggerCallOutcome | undefined => {
  const row = store
    .prepare(
      `SELECT fire_id AS fireId FROM routine_trigger_calls
       WHERE trigger_id = ? AND idempotency_key = ?`,
    )
    .get(triggerId, key);
  if (row === undefined) return undefined;
  const { fireId } = Schema.decodeUnknownSync(
    Schema.Struct({ fireId: Schema.NullOr(Schema.String) }),
  )(row);
  return fireId === null
    ? { outcome: "filtered" }
    : { fireId, outcome: "duplicate" };
};

const requireNoReplay = (
  store: StoreConnection,
  triggerId: string,
  signatureDigest: string,
): void => {
  if (
    store
      .prepare(
        "SELECT 1 FROM routine_trigger_calls WHERE trigger_id = ? AND signature_digest = ?",
      )
      .get(triggerId, signatureDigest) !== undefined
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The trigger call repeats an earlier signed call.",
    );
};

const requireUnderRate = (
  store: StoreConnection,
  trigger: RoutineTrigger,
  now: string,
): void => {
  const since = new Date(Date.parse(now) - RATE_WINDOW_MILLISECONDS);
  const { calls } = Schema.decodeUnknownSync(
    Schema.Struct({ calls: Schema.BigInt }),
  )(
    store
      .prepare(
        `SELECT COUNT(*) AS calls FROM routine_trigger_calls
         WHERE trigger_id = ? AND received_at > ?`,
      )
      .get(trigger.id, since.toISOString()),
  );
  if (calls >= BigInt(trigger.ratePerMinute))
    throw makeNodeRuntimeError(
      "saturated",
      `The trigger takes ${String(trigger.ratePerMinute)} calls a minute; retry shortly.`,
      true,
    );
};

/** A call older than any signed timestamp cannot replay, so its row goes. */
const pruneCalls = (
  store: StoreConnection,
  triggerId: string,
  now: string,
): void => {
  store
    .prepare(
      "DELETE FROM routine_trigger_calls WHERE trigger_id = ? AND received_at < ?",
    )
    .run(
      triggerId,
      new Date(Date.parse(now) - CALL_RETENTION_MILLISECONDS).toISOString(),
    );
};

const insertCall = (
  store: StoreConnection,
  call: RecordedTriggerCall & {
    readonly fireId?: string;
    readonly now: string;
  },
): void => {
  pruneCalls(store, call.triggerId, call.now);
  store
    .prepare(
      `INSERT INTO routine_trigger_calls(trigger_id, signature_digest,
         idempotency_key, outcome, fire_id, received_at)
       VALUES (?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), ?)`,
    )
    .run(
      call.triggerId,
      call.signatureDigest,
      call.idempotencyKey ?? "",
      call.fireId === undefined ? "filtered" : "fired",
      call.fireId ?? "",
      call.now,
    );
};

type TriggerContext = {
  readonly database: DatabaseSync;
  readonly now: string;
};

/** A replay fails, a repeated key answers with its first outcome, and a busy minute fails; otherwise the call is new. */
const priorOutcome = (
  store: StoreConnection,
  {
    call,
    now,
    trigger,
  }: {
    readonly call: RecordedTriggerCall;
    readonly now: string;
    readonly trigger: RoutineTrigger;
  },
): RoutineTriggerCallOutcome | undefined => {
  requireNoReplay(store, trigger.id, call.signatureDigest);
  const prior =
    call.idempotencyKey === undefined
      ? undefined
      : priorByKey(store, trigger.id, call.idempotencyKey);
  if (prior === undefined) requireUnderRate(store, trigger, now);
  return prior;
};

const appendFireRecorded = (
  database: DatabaseSync,
  {
    fireId,
    now,
    ...ids
  }: {
    readonly fireId: string;
    readonly now: string;
    readonly routineId: string;
    readonly triggerId: string;
  },
): void => {
  appendDerivedEvent(database, {
    aggregateId: fireId,
    aggregateType: "routine_fire",
    kind: "routine.fire.recorded",
    payloadJson: JSON.stringify({ fireId, ...ids, triggerKind: "webhook" }),
    recordedAt: now,
  });
};

/** Records the fire an authentic call earns, the call that earned it and the event that says so. */
const recordFire = (
  context: TriggerContext,
  {
    call,
    routine,
    trigger,
  }: {
    readonly call: RecordedTriggerCall;
    readonly routine: ReturnType<typeof readRoutine>;
    readonly trigger: RoutineTrigger;
  },
): RoutineTriggerCallOutcome => {
  const { database, now } = context;
  const fire = recordRequestedFire(database, {
    expectedRevision: routine.revision,
    fireId: `fire_${hash(`webhook|${trigger.id}|${call.signatureDigest}`).slice(0, 32)}`,
    kind: "webhook",
    now,
    routine,
  });
  insertCall(storeConnection(database), { ...call, fireId: fire.id, now });
  appendFireRecorded(database, {
    fireId: fire.id,
    now,
    routineId: routine.id,
    triggerId: trigger.id,
  });
  return { fireId: fire.id, outcome: "fired" };
};

/**
 * Records one authenticated call in one transaction, or refuses and writes
 * nothing, so a retry after a refusal still works. The order is the contract:
 * the trigger must still be active; a replay of a seen signature fails; a
 * repeated key answers with the first call's outcome; the rate cap counts the
 * last minute; a filter keeps its call from firing; then the routine's own
 * run checks gate a fire that the scheduler launches as the routine.
 */
export const recordTriggerCall = (
  context: TriggerContext,
  call: RecordedTriggerCall,
): RoutineTriggerCallOutcome => {
  const store = storeConnection(context.database);
  return store.inImmediateTransaction(() => {
    const { now } = context;
    const trigger = findTrigger(store, call.triggerId);
    if (trigger?.state !== "active") throw refused();
    const routine = readRoutine(store, trigger.routineId);
    const prior = priorOutcome(store, { call, now, trigger });
    if (prior !== undefined) return prior;
    if (!passesFilters(trigger, call.body)) {
      insertCall(store, { ...call, now });
      return { outcome: "filtered" };
    }
    return recordFire(context, { call, routine, trigger });
  });
};

export type TriggerIngress = {
  readonly operations: {
    readonly readRoutineTrigger: (
      triggerId: string,
    ) => Effect.Effect<RoutineTrigger | undefined, NodeRuntimeError>;
    readonly recordRoutineTriggerCall: (
      call: RecordedTriggerCall,
    ) => Effect.Effect<RoutineTriggerCallOutcome, NodeRuntimeError>;
  };
  /** Where signing secrets live; without it every call fails closed. */
  readonly secrets?: SecretStoreService;
};

/** The signing secret of an active trigger, or one refusal for a missing store, a missing secret or an unreadable one. */
const signingSecret = (
  ingress: TriggerIngress,
  trigger: RoutineTrigger,
): Effect.Effect<string, NodeRuntimeError> =>
  ingress.secrets === undefined
    ? Effect.fail(refused())
    : ingress.secrets.get(triggerSecretRef(trigger.id)).pipe(
        Effect.map(Redacted.value),
        Effect.tapError(() =>
          Effect.logWarning(
            "maia.node.routine_trigger_secret_unavailable",
          ).pipe(Effect.annotateLogs({ triggerId: trigger.id })),
        ),
        Effect.mapError(refused),
      );

/** The checks that read nothing: the peer, the body and key bounds, and the headers' presence. */
const requireWellFormed = (
  call: RoutineTriggerCall,
): Effect.Effect<void, NodeRuntimeError> => {
  if (!isTriggerPeer(call.peer)) return Effect.fail(outsideIngress());
  if (call.body.byteLength > MAX_ROUTINE_TRIGGER_BODY_BYTES)
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_too_large",
        "The trigger call body is over its limit.",
      ),
    );
  if (
    call.idempotencyKey !== undefined &&
    !IDEMPOTENCY_KEY.test(call.idempotencyKey)
  )
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "The trigger call's idempotency key is invalid.",
      ),
    );
  return call.signature === "" || call.timestamp === ""
    ? Effect.fail(refused())
    : Effect.void;
};

/**
 * Serves one inbound call. Every check before the transaction reads and never
 * writes: the peer, the body and key bounds, an active trigger, its secret,
 * and the signature over the exact body bytes and timestamp, which the
 * outbound webhook scheme signs the same way. Neither the secret nor the
 * signature reaches a log, an event or an error.
 */
export const executeTriggerCall = Effect.fn("Routine.executeTriggerCall")(
  function* (ingress: TriggerIngress, call: RoutineTriggerCall) {
    yield* requireWellFormed(call);
    const { body, idempotencyKey, signature, timestamp, triggerId } = call;
    const trigger = yield* ingress.operations.readRoutineTrigger(triggerId);
    if (trigger?.state !== "active") return yield* Effect.fail(refused());
    const secret = yield* signingSecret(ingress, trigger);
    const clock = yield* Effect.clockWith(Effect.succeed);
    const nowSeconds = Math.floor(clock.currentTimeMillisUnsafe() / 1000);
    if (!verifyBody({ body, nowSeconds, secret, signature, timestamp }))
      return yield* Effect.fail(refused());
    return yield* ingress.operations.recordRoutineTriggerCall({
      body,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      signatureDigest: digestOf(signature),
      triggerId: trigger.id,
    });
  },
);

/** Binds the signed route to the Node's database and secret store, nothing else. */
export const triggerExecutor =
  (resources: {
    readonly database: TriggerIngress["operations"];
    readonly secrets?: SecretStoreService;
  }) =>
  (call: RoutineTriggerCall) =>
    executeTriggerCall(
      { operations: resources.database, secrets: resources.secrets },
      call,
    );
