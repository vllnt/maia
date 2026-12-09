import { createHash, randomBytes } from "node:crypto";

import {
  DEFAULT_SECRET_HEADER,
  type SecretHttpParameters,
  type SecretHttpResult,
  secretHttpResultSchema,
  type SecretReferenceParameters,
  type SecretReferenceResult,
  secretReferenceResultSchema,
} from "@maiaos/protocol";
import {
  Clock,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../runtime/errors/index.js";
import {
  namedSecretRef,
  type SecretStoreService,
} from "../secret-store/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

import type { SecretAsker, SecretRecords } from "./records.js";
import type {
  SecretBinding,
  SecretUseCommand,
  SecretUseOutcome,
  SecretUser,
  SecretUseStart,
} from "./store.js";

/** How long a reference stays usable; it works once. */
export const SECRET_REFERENCE_TTL_MILLISECONDS = 10 * 60 * 1000;
/** The most bytes of a response body a use returns; the Node cuts the rest. */
export const MAX_SECRET_HTTP_RESPONSE_BYTES = 256 * 1024;
/** The live references one Session may hold at once. */
export const MAX_LIVE_SECRET_REFERENCES_PER_SESSION = 16;
const REQUEST_DEADLINE = "15 seconds";
const MASK = "[secret]";

/** What a live reference names: the Session that asked, the secret and when it runs out. */
type LiveReference = {
  readonly expiresAt: number;
  readonly name: string;
  readonly sessionId: string;
};
type References = Ref.Ref<ReadonlyMap<string, LiveReference>>;
/** Where a secret goes: its origin and the header that carries it. */
type Bound = { readonly header: string; readonly origin: string };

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

export type SecretUseInput = {
  readonly client: HttpClient.HttpClient;
  readonly records: SecretRecords;
  /** A Node built without a secret store holds no value and sends nothing. */
  readonly store?: SecretStoreService;
};

type UseContext = SecretUseInput & { readonly references: References };

const refused = (code: NodeRuntimeErrorCode, message: string) =>
  Effect.fail(makeNodeRuntimeError(code, message));

/** The journal and the in-memory map key a reference by its digest, never by itself. */
const referenceDigest = (reference: string): string =>
  `use_${createHash("sha256").update(reference).digest("hex")}`;

const requireBound = (
  name: string,
  binding: SecretBinding | undefined,
): Effect.Effect<Bound, NodeRuntimeError> => {
  if (binding === undefined)
    return refused(
      "secret_not_set",
      `No value is set for the secret ${name}; ask your user with secret_request.`,
    );
  return binding.origin === undefined
    ? refused(
        "secret_unbound",
        `The secret ${name} has no origin, so it goes nowhere. Your user sets a new secret with 'maia secret set <name> --origin https://<host>'.`,
      )
    : Effect.succeed({
        header: binding.header ?? DEFAULT_SECRET_HEADER,
        origin: binding.origin,
      });
};

const outOfScope = (name: string) =>
  refused(
    "secret_session_refused",
    `The secret ${name} is not set for this Session's Workspace and Project. Your user sets it for them with 'maia secret set ${name} --origin <https origin> --workspace <id> --project <id>', or answers this Session's secret_request.`,
  );

const hostRefused = (name: string) =>
  refused(
    "secret_session_refused",
    `This Session has host authority: it runs as the Node's user, so the Node gives it no secret but one it asked for itself with secret_request, and ${name} answers no request of this Session. Ask for it, or use a sandboxed Session.`,
  );

/**
 * A host-authority Session uses the one secret whose set answered its own
 * card while the Session ran (D-198, amended); the Node refuses it every
 * other secret. A Session without host authority needs no ask.
 */
const requireOwnAsk = (
  context: UseContext,
  name: string,
  user: SecretUser & { readonly sessionId: string },
) =>
  user.hostAuthority
    ? context.records
        .answered(name, user.sessionId)
        .pipe(
          Effect.flatMap((answered) =>
            answered ? Effect.void : hostRefused(name),
          ),
        )
    : Effect.void;

/**
 * The binding, for a Session of the exact Workspace and Project the person
 * set the secret for. A secret set for no Workspace reaches no Session, and
 * a host-authority Session reaches no secret but one it asked for.
 */
const boundOf = (
  context: UseContext,
  name: string,
  user: SecretUser & { readonly sessionId: string },
) =>
  context.records.binding(name).pipe(
    Effect.flatMap((binding) =>
      requireBound(name, binding).pipe(
        Effect.filterOrElse(
          () =>
            binding?.workspaceId === user.workspaceId &&
            binding.projectId === user.projectId,
          () => outOfScope(name),
        ),
      ),
    ),
    Effect.tap(() => requireOwnAsk(context, name, user)),
  );

/** The Session that asks, from the Node's own records; the Node refuses a Session it does not know. */
const userOf = (context: UseContext, sessionId: string) =>
  context.records
    .user(sessionId)
    .pipe(
      Effect.flatMap((user) =>
        user === undefined
          ? refused(
              "secret_session_refused",
              "The Node does not know this Session.",
            )
          : Effect.succeed({ ...user, sessionId }),
      ),
    );

const requireStore = (store: SecretStoreService | undefined) =>
  store === undefined
    ? refused("command_not_implemented", "This Node has no secret store.")
    : Effect.succeed(store);

/** Drops references that ran out, so the map holds live ones alone. */
const live = (
  references: ReadonlyMap<string, LiveReference>,
  now: number,
): Map<string, LiveReference> =>
  new Map([...references].filter(([, entry]) => entry.expiresAt > now));

const heldBy = (
  references: ReadonlyMap<string, LiveReference>,
  sessionId: string,
): number =>
  [...references.values()].filter((entry) => entry.sessionId === sessionId)
    .length;

const referenceLimit = () =>
  refused(
    "secret_request_limit",
    `The Session already holds ${String(MAX_LIVE_SECRET_REFERENCES_PER_SESSION)} live secret references; use one or let it run out first.`,
  );

/** Mints a handle and keeps its digest; a Session at its limit gets none. */
const issue = (references: References, entry: LiveReference, now: number) =>
  Ref.modify(references, (current) => {
    const kept = live(current, now);
    if (heldBy(kept, entry.sessionId) >= MAX_LIVE_SECRET_REFERENCES_PER_SESSION)
      return [Option.none<string>(), kept] as const;
    const reference = `secretref_${randomBytes(32).toString("hex")}`;
    kept.set(referenceDigest(reference), entry);
    return [Option.some(reference), kept] as const;
  }).pipe(
    Effect.flatMap(
      Option.match({ onNone: referenceLimit, onSome: Effect.succeed }),
    ),
  );

const invalidReference = () =>
  refused(
    "secret_reference_invalid",
    "The secret reference is unknown, used, expired or another Session's. Ask for a new one with secret_reference.",
  );

/** Removes the reference whatever happens next, so it works once even when the send fails. */
const take = (
  references: References,
  digest: string,
  { now, sessionId }: { readonly now: number; readonly sessionId: string },
) =>
  Ref.modify(references, (current) => {
    const entry = current.get(digest);
    const kept = live(current, now);
    kept.delete(digest);
    return [entry, kept] as const;
  }).pipe(
    Effect.flatMap((entry) =>
      entry?.sessionId !== sessionId || entry.expiresAt <= now
        ? invalidReference()
        : Effect.succeed(entry),
    ),
  );

/** The URL must sit on the bound origin, over HTTPS, with no user part. */
const requireOrigin = (url: string, origin: string) => {
  const target = new URL(url);
  return target.protocol === "https:" &&
    target.username === "" &&
    target.password === "" &&
    target.origin === origin
    ? Effect.succeed(target)
    : refused(
        "secret_origin_refused",
        `This secret goes to ${origin} alone; the URL names another origin.`,
      );
};

const requireOwnHeaders = (
  { body, headers, method }: SecretHttpParameters,
  header: string,
) => {
  if (headers !== undefined && Object.hasOwn(headers, header))
    return refused(
      "configuration_invalid",
      `The ${header} header carries the secret; send the request without it.`,
    );
  return body !== undefined && (method === "GET" || method === "HEAD")
    ? refused("configuration_invalid", `A ${method} request takes no body.`)
    : Effect.void;
};

/** The value, refused when a request header could not carry it. */
const readValue = (store: SecretStoreService, name: string) =>
  store.get(namedSecretRef(name)).pipe(
    Effect.map(Redacted.value),
    Effect.filterOrElse(
      (value) => !/[\r\n]/u.test(value),
      () =>
        refused(
          "secret_unbound",
          `The secret ${name} holds a line break, which a request header cannot carry.`,
        ),
    ),
  );

/** The header value: a bearer token for `authorization`, the value itself for any other header. */
const headerValue = (header: string, value: string): string =>
  header === DEFAULT_SECRET_HEADER ? `Bearer ${value}` : value;

type Outgoing = {
  readonly bound: Bound;
  readonly parameters: SecretHttpParameters;
  readonly target: URL;
  readonly value: string;
};

const buildRequest = ({ bound, parameters, target, value }: Outgoing) => {
  const request = HttpClientRequest.make(parameters.method)(target, {
    headers: {
      ...parameters.headers,
      [bound.header]: headerValue(bound.header, value),
    },
  });
  return parameters.body === undefined
    ? request
    : HttpClientRequest.bodyText(request, parameters.body);
};

type Received = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
  readonly truncated: boolean;
};

const nothingReceived = (): Received => ({
  bytes: 0,
  chunks: [],
  truncated: false,
});

const append = (state: Received, chunk: Uint8Array): Received => {
  const room = MAX_SECRET_HTTP_RESPONSE_BYTES - state.bytes;
  return chunk.byteLength <= room
    ? {
        bytes: state.bytes + chunk.byteLength,
        chunks: [...state.chunks, chunk],
        truncated: false,
      }
    : {
        bytes: MAX_SECRET_HTTP_RESPONSE_BYTES,
        chunks: [...state.chunks, chunk.subarray(0, room)],
        truncated: true,
      };
};

/** Reads at most the response cap and stops there. */
const readCapped = <TError>(stream: Stream.Stream<Uint8Array, TError>) =>
  stream.pipe(
    Stream.scan(nothingReceived, append),
    Stream.takeUntil((state) => state.truncated),
    Stream.runLast,
    Effect.map(Option.getOrElse(nothingReceived)),
  );

/**
 * Masks every copy of the value, and a cut body that ends with the start of
 * one, so no part of the value leaves the Node.
 */
export const maskSecret = (text: string, value: string): string => {
  const masked = text.replaceAll(value, MASK);
  const cut = Array.from({ length: value.length - 1 }, (_, index) =>
    value.slice(0, value.length - 1 - index),
  ).find((prefix) => masked.endsWith(prefix));
  return cut === undefined ? masked : `${masked.slice(0, -cut.length)}${MASK}`;
};

type Response = {
  readonly body: string;
  readonly contentType?: string;
  readonly status: number;
  readonly truncated: boolean;
};

/** How one request with the value ended, and the response when the origin answered. */
type Attempt = {
  readonly outcome: SecretUseOutcome;
  readonly response?: Response;
  readonly status?: number;
};

const ended = (outcome: SecretUseOutcome, status?: number): Attempt =>
  status === undefined ? { outcome } : { outcome, status };

/** The refusal a use that ended without a response gives, now and on every retry. */
const unanswered = (outcome: SecretUseOutcome, origin: string) => {
  if (outcome === "redirect_refused")
    return refused(
      "secret_origin_refused",
      `${origin} answered with a redirect; the Node never follows one with a secret.`,
    );
  if (outcome === "unknown")
    return refused(
      "outcome_unknown",
      `The Node stopped before it learned how the request to ${origin} ended; ask for a new reference to try again.`,
    );
  return outcome === "timeout"
    ? refused(
        "deadline_exceeded",
        `${origin} did not answer within ${REQUEST_DEADLINE}.`,
      )
    : refused(
        "transport_failed",
        `The request to ${origin} failed before a full response; ask for a new reference to try again.`,
      );
};

/** The content type, every copy of the value masked, and a cut copy when the cap cuts it. */
const contentTypeOf = (header: string | undefined, value: string) => {
  if (header === undefined) return {};
  const whole = header.replaceAll(value, MASK);
  return {
    contentType:
      whole.length <= 256 ? whole : maskSecret(whole.slice(0, 256), value),
  };
};

/** Reads the body of an answer that is no redirect; a read that breaks is an outcome too. */
const readAnswer = (
  response: HttpClientResponse.HttpClientResponse,
  value: string,
): Effect.Effect<Attempt> =>
  readCapped(response.stream).pipe(
    Effect.map((received): Attempt => ({
      outcome: "responded",
      response: {
        body: maskSecret(
          Buffer.concat(received.chunks).toString("utf8"),
          value,
        ),
        ...contentTypeOf(response.headers["content-type"], value),
        status: response.status,
        truncated: received.truncated,
      },
      status: response.status,
    })),
    Effect.orElseSucceed(() => ended("transport_failed", response.status)),
  );

/**
 * One request with the value in its header. It never fails: every end, a
 * refused redirect, a deadline or a failed connection or body read included,
 * is an outcome the Node records, since the value may have left either way.
 */
const exchange = (
  client: HttpClient.HttpClient,
  outgoing: Outgoing,
): Effect.Effect<Attempt> =>
  client.execute(buildRequest(outgoing)).pipe(
    Effect.flatMap((response) =>
      response.status >= 300 && response.status < 400
        ? Effect.succeed(ended("redirect_refused", response.status))
        : readAnswer(response, outgoing.value),
    ),
    Effect.orElseSucceed(() => ended("transport_failed")),
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
      orElse: () => Effect.succeed(ended("timeout")),
    }),
    Effect.scoped,
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  );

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
