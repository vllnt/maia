import {
  type SecretHttpParameters,
  type SecretHttpResult,
  secretHttpResultSchema,
  type SecretReferenceParameters,
  type SecretReferenceResult,
  secretReferenceResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, Exit, Layer, Ref, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SecretStoreService } from "../secret-store/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import type { SecretAsker, SecretRecords } from "./records.js";
import type { SecretUseCommand, SecretUser, SecretUseStart } from "./store.js";
import {
  ended,
  exchange,
  type Outgoing,
  readValue,
  requireOrigin,
  requireOwnHeaders,
  type Response,
  unanswered,
} from "./use-http.js";
import {
  boundOf,
  issue,
  type LiveReference,
  referenceDigest,
  requireStore,
  SECRET_REFERENCE_TTL_MILLISECONDS,
  type SecretUseInput,
  take,
  type UseContext,
  userOf,
} from "./use-scope.js";

/**
 * A Session's use of a secret a person set with an origin (SECRET-REQUEST).
 * `reference` hands out an opaque handle that works once, for ten minutes,
 * for the Session that asked, when that Session sits in the Workspace and
 * Project the person set the secret for and, with host authority, asked for
 * this secret itself (D-198, amended). `send`
 * takes that handle back, puts the value in the bound header and sends one
 * HTTPS request to the bound origin. The value reaches the request alone: no
 * result, error, event or receipt carries it.
 */
export type SecretUseService = {
  readonly reference: (
    sessionId: string,
    parameters: SecretReferenceParameters,
  ) => Effect.Effect<SecretReferenceResult, NodeRuntimeError>;
  readonly send: (
    asker: SecretAsker,
    parameters: SecretHttpParameters,
  ) => Effect.Effect<SecretHttpResult, NodeRuntimeError>;
};

const recordSchema = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      origin: Schema.String,
      outcome: Schema.Literals([
        "redirect_refused",
        "responded",
        "timeout",
        "transport_failed",
        "unknown",
      ]),
      status: Schema.optional(Schema.Number),
    }),
  ),
);

type UseRecord = ReturnType<typeof recordSchema>;

const invalidResult = () =>
  makeNodeRuntimeError("internal_error", "The secret use result is invalid.");

/** The result of a use the origin answered; a replay carries the receipt and no body. */
const answeredResult = (
  commandId: string,
  persisted: PersistedCommandResult,
  {
    name,
    origin,
    response,
    status,
  }: UseRecord & { readonly response?: Response | undefined },
) =>
  Effect.try({
    catch: invalidResult,
    try: () =>
      secretHttpResultSchema.parse({
        ...(response ?? { truncated: false }),
        commandId,
        delivery:
          persisted.duplicate || response === undefined ? "duplicate" : "new",
        method: "secret.http",
        name,
        origin,
        receipt: commandReceiptFromPersisted(commandId, persisted),
        status,
      }),
  });

/** The result of a use; one that ended without a response fails the same way on every retry. */
const useResult = (
  commandId: string,
  persisted: PersistedCommandResult,
  response?: Response,
) =>
  Effect.try({
    catch: invalidResult,
    try: () => recordSchema(persisted.resultJson),
  }).pipe(
    Effect.flatMap((record) =>
      record.outcome === "responded"
        ? answeredResult(commandId, persisted, { ...record, response })
        : unanswered(record.outcome, record.origin),
    ),
  );

/** Spends the reference and checks every bound before the Node reads the value. */
const prepare = Effect.fn("SecretUse.prepare")(function* (
  context: UseContext,
  user: SecretUser & { readonly sessionId: string },
  parameters: SecretHttpParameters,
) {
  const { sessionId } = user;
  const now = yield* Clock.currentTimeMillis;
  const { name } = yield* take(
    context.references,
    referenceDigest(parameters.reference),
    { now, sessionId },
  );
  const bound = yield* boundOf(context, name, user);
  const target = yield* requireOrigin(parameters.url, bound.origin);
  yield* requireOwnHeaders(parameters, bound.header);
  const store = yield* requireStore(context.store);
  const value = yield* readValue(store, name);
  const outgoing: Outgoing = { bound, parameters, target, value };
  return { name, outgoing };
});

/**
 * Writes the intent, sends and records the end, as one step an interruption
 * cannot split: the send alone stays interruptible, so the deadline holds. A
 * send that an interruption or a defect ends records the use as `unknown`,
 * then ends the same way.
 */
const sendAndRecord = (
  context: UseContext,
  command: SecretUseCommand,
  {
    outgoing,
    start,
  }: { readonly outgoing: Outgoing; readonly start: SecretUseStart },
) =>
  Effect.uninterruptibleMask((restore) =>
    context.records.startUse(command, start).pipe(
      Effect.andThen(Effect.exit(restore(exchange(context.client, outgoing)))),
      Effect.flatMap((exit) => {
        const { response, ...ending } = Exit.isSuccess(exit)
          ? exit.value
          : ended("unknown");
        return context.records
          .recordUse(command, { ...ending, ...start })
          .pipe(
            Effect.flatMap((persisted) =>
              Exit.isSuccess(exit)
                ? Effect.succeed({ persisted, response })
                : Effect.failCause(exit.cause),
            ),
          );
      }),
    ),
  );

const send = Effect.fn("SecretUse.send")(function* (
  context: UseContext,
  { actorId, sessionId }: SecretAsker,
  parameters: SecretHttpParameters,
): Effect.fn.Return<SecretHttpResult, NodeRuntimeError> {
  const command = {
    actorId,
    commandId: parameters.commandId,
    referenceDigest: referenceDigest(parameters.reference),
  };
  const replayed = yield* context.records.findUse(command);
  if (replayed !== undefined)
    return yield* useResult(parameters.commandId, replayed);
  const user = yield* userOf(context, sessionId);
  const { name, outgoing } = yield* prepare(context, user, parameters);
  const { persisted, response } = yield* sendAndRecord(context, command, {
    outgoing,
    start: {
      method: parameters.method,
      name,
      origin: outgoing.bound.origin,
      sessionId,
    },
  });
  return yield* useResult(parameters.commandId, persisted, response);
});

const reference = Effect.fn("SecretUse.reference")(function* (
  context: UseContext,
  sessionId: string,
  { name }: SecretReferenceParameters,
): Effect.fn.Return<SecretReferenceResult, NodeRuntimeError> {
  const user = yield* userOf(context, sessionId);
  const { header, origin } = yield* boundOf(context, name, user);
  yield* requireStore(context.store);
  const now = yield* Clock.currentTimeMillis;
  const expiresAt = now + SECRET_REFERENCE_TTL_MILLISECONDS;
  const handle = yield* issue(
    context.references,
    { expiresAt, name, sessionId },
    now,
  );
  return yield* Effect.try({
    catch: invalidResult,
    try: () =>
      secretReferenceResultSchema.parse({
        expiresAt: new Date(expiresAt).toISOString(),
        header,
        method: "secret.reference",
        name,
        origin,
        reference: handle,
      }),
  });
});

/**
 * One registry of live references per Node; they live in memory and end with
 * it. It first records each request a stopped Node left without an end, as
 * `unknown`, so every request that left has its receipt. A record that fails
 * here leaves its intent for the next start and never stops this one.
 */
export const makeSecretUse = (
  input: SecretUseInput,
): Effect.Effect<SecretUseService> =>
  input.records.settleUnfinishedUses().pipe(
    Effect.catch((error) =>
      Effect.logWarning("maia.secret.use_settle_failed", error.code),
    ),
    Effect.andThen(Ref.make<ReadonlyMap<string, LiveReference>>(new Map())),
    Effect.map((references): SecretUseService => {
      const context: UseContext = { ...input, references };
      return {
        reference: (sessionId, parameters) =>
          reference(context, sessionId, parameters),
        send: (asker, parameters) => send(context, asker, parameters),
      };
    }),
  );

/**
 * The platform `fetch` with redirects handed back rather than followed, so
 * the Node refuses one before the value goes anywhere else.
 */
export const secretHttpClientLayer: Layer.Layer<HttpClient.HttpClient> =
  FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
    ),
  );

/** What the Node composes a use service from: its journal and its secret store. */
export type HostSecretUseInput = {
  readonly secrets?: SecretStoreService;
  readonly storage: {
    readonly database: { readonly secretRecords: SecretRecords };
  };
};

/** The Node's use service over the platform `fetch`, with redirects refused. */
export const makeHostSecretUse = ({
  secrets,
  storage,
}: HostSecretUseInput): Effect.Effect<SecretUseService> =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) =>
      makeSecretUse({
        client,
        records: storage.database.secretRecords,
        ...(secrets === undefined ? {} : { store: secrets }),
      }),
    ),
    Effect.provide(secretHttpClientLayer),
  );

export { maskSecret, MAX_SECRET_HTTP_RESPONSE_BYTES } from "./use-http.js";
export {
  MAX_LIVE_SECRET_REFERENCES_PER_SESSION,
  SECRET_REFERENCE_TTL_MILLISECONDS,
  type SecretUseInput,
} from "./use-scope.js";
