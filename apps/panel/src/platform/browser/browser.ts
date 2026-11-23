import {
  NODE_API_JSON_CONTENT_TYPE,
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  protocolErrorEnvelopeSchema,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
} from "@maiaos/protocol";
import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { Effect, Layer, Option } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

type Envelope = Parameters<MaiaTransport["request"]>[0];

/** What a host gives the browser transport. */
export type BrowserTransportOptions = {
  /** Replaces the platform `fetch`; a test passes its own. */
  readonly fetch?: typeof globalThis.fetch;
  /** Told when the Node refuses the session (HTTP 401): it expired, it ended at a sign-out, or it never existed. */
  readonly onSignedOut?: () => void;
  /** The origin that serves the panel, for example `http://127.0.0.1:41000`. */
  readonly origin: string;
  /** The session value the sign-in returned, or none before a sign-in. */
  readonly session?: () => Option.Option<string>;
};

/** The cookie rides along on a same-origin request; a redirect fails the request. */
const REQUEST_INIT: RequestInit = {
  cache: "no-store",
  credentials: "same-origin",
  redirect: "error",
  referrerPolicy: "no-referrer",
};

/** The platform `fetch`, or a test's, under the panel's request settings. */
export const clientLayer = (fetch: typeof globalThis.fetch | undefined) =>
  (fetch === undefined
    ? FetchHttpClient.layer
    : FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
      )
  ).pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, REQUEST_INIT)),
  );

const failure = (message: string, cause: unknown) =>
  new MaiaClientError("transport_failure", message, { cause });

/** The header the Node reads beside the cookie: the session value, or no header before a sign-in. */
export const sessionHeaders = (session: Option.Option<string>) =>
  Option.match(session, {
    onNone: () => ({}),
    onSome: (value) => ({ [NODE_API_PANEL_SESSION_HEADER]: value }),
  });

/**
 * The request for one envelope: the panel's operation path, the Node API's
 * method and body, and the session value in the header the Node reads beside
 * the cookie. The Node answers an operation path of its own because the
 * session cookie carries `Path=/panel/`, and a browser sends it to no other
 * path.
 */
const operationRequest = (
  origin: string,
  session: Option.Option<string>,
  envelope: Envelope,
) =>
  Effect.try({
    catch: (cause) =>
      failure("The Maia Node API request failed runtime validation.", cause),
    try: () => JSON.stringify(protocolRequestEnvelopeSchema.parse(envelope)),
  }).pipe(
    Effect.map((body) =>
      HttpClientRequest.post(`${origin}${NODE_API_PANEL_OPERATION_PATH}`).pipe(
        HttpClientRequest.setHeaders(sessionHeaders(session)),
        HttpClientRequest.bodyText(body, NODE_API_JSON_CONTENT_TYPE),
      ),
    ),
  );

/**
 * A success or an error envelope; a body that is neither fails. The transport
 * checks each envelope against the generic protocol envelope, not the
 * operation registry, so it carries an operation the registry lacks yet; the
 * caller's schema decodes the result. The Node checks every request against
 * its registry.
 */
const responseEnvelope = (json: unknown): unknown => {
  const success = protocolSuccessEnvelopeSchema.safeParse(json);
  return success.success
    ? success.data
    : protocolErrorEnvelopeSchema.parse(json);
};

const decodeResponse = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap((json) => Effect.try(() => responseEnvelope(json))),
    Effect.mapError(
      (cause) =>
        new MaiaClientError(
          "invalid_response",
          "The Maia Node API response failed runtime validation.",
          { cause },
        ),
    ),
  );

/** How long the panel waits for the Node to answer one request. */
const DEADLINE = "30 seconds";

/** Gives a request the panel's deadline: no answer in time fails it as `outcome_unknown`. */
export const withDeadline = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: DEADLINE,
      orElse: () =>
        Effect.fail(
          new MaiaClientError(
            "outcome_unknown",
            "The Maia Node API request outcome is unknown.",
          ),
        ),
    }),
  );

/** The Node's answer to a request without a live session. */
const UNAUTHORIZED = 401;

const send = (options: BrowserTransportOptions, envelope: Envelope) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = yield* operationRequest(
      options.origin,
      options.session?.() ?? Option.none(),
      envelope,
    );
    const response = yield* client
      .execute(request)
      .pipe(
        Effect.mapError((cause) =>
          failure("The Maia Node API request failed.", cause),
        ),
      );
    if (response.status === UNAUTHORIZED)
      yield* Effect.sync(() => options.onSignedOut?.());
    return yield* decodeResponse(response);
  }).pipe(Effect.scoped, withDeadline);

/**
 * Posts one envelope over the host's `fetch` and decodes the answer. A request
 * the Node leaves unanswered past the deadline fails as `outcome_unknown`, as
 * the SDK's own transport fails it: the Node may have run it. Interrupting it
 * aborts the fetch.
 */
export const exchange = (
  options: BrowserTransportOptions,
  envelope: Envelope,
) => send(options, envelope).pipe(Effect.provide(clientLayer(options.fetch)));

/** The error a caller sees for a rejection: an aborted signal reads as cancellation. */
const clientError = (error: unknown, signal?: AbortSignal): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  return signal?.aborted === true
    ? new MaiaClientError(
        "cancelled",
        "The Maia Node API request was cancelled.",
        {
          cause: error,
        },
      )
    : failure("The Maia Node API transport failed.", error);
};

/**
 * A transport that posts each envelope to the panel's operation path on the
 * origin that served the panel, in the Node API's HTTP request format. It
 * sends the browser's own cookie (`credentials: "same-origin"`) and the
 * session value in the Node's panel session header, and never an
 * `Authorization` header. A 401 tells the host the session ended. The Promise returned at the SDK's transport boundary runs one
 * Effect program per request; an aborted signal interrupts the request.
 */
export const createBrowserTransport = (
  options: BrowserTransportOptions,
): MaiaTransport => ({
  request: (envelope, requestOptions) => {
    const signal = requestOptions?.signal;
    return Effect.runPromise(
      exchange(options, envelope),
      signal === undefined ? undefined : { signal },
    ).catch((error: unknown) => {
      throw clientError(error, signal);
    });
  },
});
