import {
  MAX_NODE_API_BODY_BYTES,
  NODE_API_AUTHORIZATION_HEADER,
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_HTTP_METHOD,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_JSON_CONTENT_TYPE,
  NODE_API_OPERATION_PATH,
  NODE_API_PAIRING_SCHEME,
  NODE_API_PRINCIPAL_HEADER,
  NODE_API_SESSION_CREDENTIAL_SCHEME,
  nodeApiHttpRequestSchema,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import {
  type LocalNodeEffectClient,
  makeLocalNodeEffectClient,
} from "../../client/effect.js";
import {
  type MaiaEffectTransport,
  makeLocalNodeEffectRequester,
} from "../../request/effect.js";
import type { TransportRequestOptions } from "../../request/index.js";
import { requestDeadlineMs } from "../deadlines/index.js";

import {
  dispatchFailure,
  type NodeApiTransportError,
  toClientError,
  transportError,
} from "./failure.js";
import {
  type NodeApiEffectTransportOptions,
  parseOptions,
  requireSingleAuthority,
  resolveCredential,
} from "./options.js";
import { decodeHttpResponse } from "./response.js";

const MAX_HTTP_IN_FLIGHT_REQUESTS = 8;

type DispatchState = { dispatched: boolean };

type HttpRequestContext = {
  readonly dispatchState: DispatchState;
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly options: NodeApiEffectTransportOptions;
  readonly signal?: AbortSignal;
};

type ParsedOptions = Effect.Success<ReturnType<typeof parseOptions>>;

const encodeHttpBody = (envelope: ProtocolRequestEnvelope<unknown>) =>
  Effect.try({
    catch: () =>
      transportError(
        "transport_failure",
        "The Maia Node API request failed runtime validation.",
      ),
    try: () => JSON.stringify(nodeApiHttpRequestSchema.parse(envelope)),
  }).pipe(
    Effect.filterOrFail(
      (body) =>
        new TextEncoder().encode(body).byteLength <= MAX_NODE_API_BODY_BYTES,
      () =>
        transportError(
          "transport_failure",
          "The Maia Node API request exceeded its resource limit.",
        ),
    ),
  );

const AUTHORIZATION_SCHEMES = {
  bearer: "Bearer",
  pairing: NODE_API_PAIRING_SCHEME,
  session: NODE_API_SESSION_CREDENTIAL_SCHEME,
} as const;

const authorizationValue = (options: ParsedOptions, token: string): string =>
  `${AUTHORIZATION_SCHEMES[options.authorizationScheme]} ${token}`;

const requestHeaders = (options: ParsedOptions, token: string): Headers => {
  const headers = new Headers([
    ["content-type", NODE_API_JSON_CONTENT_TYPE],
    [NODE_API_AUTHORIZATION_HEADER, authorizationValue(options, token)],
  ]);
  if (options.invocationAuthentication !== undefined) {
    headers.set(
      NODE_API_INVOCATION_CREDENTIAL_HEADER,
      options.invocationAuthentication.credential,
    );
  }
  if (options.principal !== undefined)
    headers.set(NODE_API_PRINCIPAL_HEADER, NODE_API_COORDINATOR_PRINCIPAL);
  return headers;
};

type DispatchInput = {
  readonly body: string;
  readonly context: HttpRequestContext;
  readonly options: ParsedOptions & { readonly fetch: typeof globalThis.fetch };
  readonly token: string;
};

const forwardAbort = (
  source: AbortSignal,
  target: AbortController,
): (() => void) => {
  const abort = (): void => {
    target.abort(source.reason);
  };
  if (source.aborted) abort();
  else source.addEventListener("abort", abort, { once: true });
  return () => {
    source.removeEventListener("abort", abort);
  };
};

const combinedRequestSignal = (
  effectSignal: AbortSignal,
  callerSignal?: AbortSignal,
): { readonly release: () => void; readonly signal: AbortSignal } => {
  const controller = new AbortController();
  const releases = [forwardAbort(effectSignal, controller)];
  if (callerSignal !== undefined) {
    releases.push(forwardAbort(callerSignal, controller));
  }
  return {
    release: () => {
      releases.forEach((release) => {
        release();
      });
    },
    signal: controller.signal,
  };
};

const dispatchHttpRequest = (input: DispatchInput) =>
  Effect.tryPromise({
    catch: () => dispatchFailure(input.context.dispatchState.dispatched),
    try: (effectSignal) => {
      const combined = combinedRequestSignal(
        effectSignal,
        input.context.signal,
      );
      input.context.dispatchState.dispatched = true;
      return input.options
        .fetch(`${input.options.endpoint.origin}${NODE_API_OPERATION_PATH}`, {
          body: input.body,
          cache: "no-store",
          credentials: "omit",
          headers: requestHeaders(input.options, input.token),
          method: NODE_API_HTTP_METHOD,
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: combined.signal,
        })
        .finally(combined.release);
    },
  });

const executeHttpRequest = Effect.fn("NodeApiTransport.request")(function* (
  context: HttpRequestContext,
) {
  const options = yield* requireSingleAuthority(context.options).pipe(
    Effect.flatMap(parseOptions),
  );
  if (typeof options.fetch !== "function") {
    return yield* Effect.fail(
      transportError(
        "transport_failure",
        "No Maia Node API HTTP implementation is available.",
      ),
    );
  }
  const [body, token] = yield* Effect.all([
    encodeHttpBody(context.envelope),
    resolveCredential(options.credential),
  ]);
  const response = yield* dispatchHttpRequest({
    body,
    context,
    options: { ...options, fetch: options.fetch },
    token,
  });
  return yield* decodeHttpResponse(
    response,
    `${options.endpoint.origin}${NODE_API_OPERATION_PATH}`,
    context.envelope,
  );
});

const deadlineFailure = (state: DispatchState): NodeApiTransportError =>
  state.dispatched
    ? transportError(
        "outcome_unknown",
        "The Maia Node API request outcome is unknown.",
      )
    : transportError(
        "deadline_exceeded",
        "The Maia Node API request deadline expired before dispatch.",
      );

const admitHttpRequest = (
  concurrency: Semaphore.Semaphore,
  context: HttpRequestContext,
) =>
  concurrency
    .withPermitsIfAvailable(1)(
      executeHttpRequest(context).pipe(
        Effect.timeoutOrElse({
          duration: requestDeadlineMs(context.envelope),
          orElse: () => Effect.fail(deadlineFailure(context.dispatchState)),
        }),
      ),
    )
    .pipe(
      Effect.flatMap((admitted) =>
        Option.isSome(admitted)
          ? Effect.succeed(admitted.value)
          : Effect.fail(
              transportError(
                "saturated",
                "The Maia Node API transport reached its concurrency limit.",
              ),
            ),
      ),
    );

/** One Node API request: admitted against the in-flight bound, under the request deadline. */
export type NodeApiHttpRequest = (
  envelope: ProtocolRequestEnvelope<unknown>,
  requestOptions?: TransportRequestOptions,
) => Effect.Effect<unknown, unknown>;

/** The admitted, deadline-bound HTTP request; failures stay raw for the caller to map. */
export const makeNodeApiHttpRequest = (
  options: NodeApiEffectTransportOptions,
): NodeApiHttpRequest => {
  const concurrency = Semaphore.makeUnsafe(MAX_HTTP_IN_FLIGHT_REQUESTS);
  return (envelope, requestOptions) => {
    const signal = requestOptions?.signal;
    return admitHttpRequest(concurrency, {
      dispatchState: { dispatched: false },
      envelope,
      options,
      ...(signal === undefined ? {} : { signal }),
    });
  };
};

/** The Node API transport as Effect values; interruption aborts the HTTP request. */
export const makeNodeApiEffectTransport = (
  options: NodeApiEffectTransportOptions,
): MaiaEffectTransport => {
  const request = makeNodeApiHttpRequest(options);
  return {
    request: (envelope, requestOptions) =>
      request(envelope, requestOptions).pipe(
        Effect.mapError((error) =>
          toClientError(error, requestOptions?.signal),
        ),
      ),
  };
};

/** The Effect client of one authenticated Node API endpoint. */
export const createNodeApiEffectClient = (
  options: NodeApiEffectTransportOptions,
): LocalNodeEffectClient =>
  makeLocalNodeEffectClient(
    makeLocalNodeEffectRequester(makeNodeApiEffectTransport(options)),
  );
