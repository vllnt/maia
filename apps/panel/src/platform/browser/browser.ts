import {
  NODE_API_JSON_CONTENT_TYPE,
  nodeApiHttpRequestSchema,
  nodeApiHttpResponseSchema,
} from "@maiaos/protocol";
import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

/**
 * The header that carries the panel's session value on every request.
 * PENDING(#389): the Node does not define the header yet, so the panel sends
 * this name and a placeholder value. The test relay drops both and adds the
 * test Node's own credential. The panel never sends `Authorization`.
 */
export const PANEL_SESSION_HEADER = {
  name: "x-maia-panel-session",
  value: "pending-389",
} as const;

/**
 * The path the panel posts operations to. The request and the response have the
 * Node API's operation format; the path differs because the panel's session
 * cookie carries `Path=/panel/`, and a browser sends it to no other path.
 * PENDING(#389): the Node does not serve this path yet.
 */
export const PANEL_OPERATION_PATH = "/panel/api/operations";

type Envelope = Parameters<MaiaTransport["request"]>[0];

/** What a host gives the browser transport. */
export type BrowserTransportOptions = {
  /** Replaces the platform `fetch`; a test passes its own. */
  readonly fetch?: typeof globalThis.fetch;
  /** The origin that serves the panel, for example `http://127.0.0.1:41000`. */
  readonly origin: string;
};

/** The cookie rides along on a same-origin request; a redirect fails the request. */
const REQUEST_INIT: RequestInit = {
  cache: "no-store",
  credentials: "same-origin",
  redirect: "error",
  referrerPolicy: "no-referrer",
};

const clientLayer = (fetch: typeof globalThis.fetch | undefined) =>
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

/** The request for one envelope: the panel's operation path, and the Node API's method and body. */
const operationRequest = (origin: string, envelope: Envelope) =>
  Effect.try({
    catch: (cause) =>
      failure("The Maia Node API request failed runtime validation.", cause),
    try: () => JSON.stringify(nodeApiHttpRequestSchema.parse(envelope)),
  }).pipe(
    Effect.map((body) =>
      HttpClientRequest.post(`${origin}${PANEL_OPERATION_PATH}`).pipe(
        HttpClientRequest.setHeader(
          PANEL_SESSION_HEADER.name,
          PANEL_SESSION_HEADER.value,
        ),
        HttpClientRequest.bodyText(body, NODE_API_JSON_CONTENT_TYPE),
      ),
    ),
  );

const decodeResponse = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap((json) =>
      Effect.try(() => nodeApiHttpResponseSchema.parse(json)),
    ),
    Effect.mapError(
      (cause) =>
        new MaiaClientError(
          "invalid_response",
          "The Maia Node API response failed runtime validation.",
          { cause },
        ),
    ),
  );

const send = (origin: string, envelope: Envelope) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = yield* operationRequest(origin, envelope);
    const response = yield* client
      .execute(request)
      .pipe(
        Effect.mapError((cause) =>
          failure("The Maia Node API request failed.", cause),
        ),
      );
    return yield* decodeResponse(response);
  }).pipe(Effect.scoped);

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
 * origin that served the panel, in the Node API's HTTP request format. It sends the browser's own cookie
 * (`credentials: "same-origin"`) and the session header above, and holds no
 * credential. The Promise returned at the SDK's transport boundary runs one
 * Effect program per request; an aborted signal interrupts the request.
 */
export const createBrowserTransport = (
  options: BrowserTransportOptions,
): MaiaTransport => {
  const layer = clientLayer(options.fetch);
  return {
    request: (envelope, requestOptions) => {
      const signal = requestOptions?.signal;
      return Effect.runPromise(
        send(options.origin, envelope).pipe(Effect.provide(layer)),
        signal === undefined ? undefined : { signal },
      ).catch((error: unknown) => {
        throw clientError(error, signal);
      });
    },
  };
};
