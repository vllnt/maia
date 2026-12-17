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
  nodeApiAuthenticationSchema,
  nodeApiEndpointSchema,
  nodeApiHttpRequestSchema,
  type NodeApiHttpResponse,
  nodeApiHttpResponseSchema,
  nodeApiInvocationAuthenticationSchema,
  nodeApiLoopbackEndpointSchema,
  type ProtocolError,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  type LocalNodeEffectClient,
  makeLocalNodeEffectClient,
} from "../client/effect.js";
import {
  type MaiaEffectTransport,
  makeLocalNodeEffectRequester,
} from "../request/effect.js";
import {
  MaiaClientError,
  type TransportRequestOptions,
} from "../request/index.js";

import { requestDeadlineMs } from "./deadlines.js";
import { platformFetch } from "./fetch.js";
import type {
  NodeApiCredential,
  NodeApiTransportOptions,
} from "./transport.js";

const MAX_HTTP_IN_FLIGHT_REQUESTS = 8;

/** A credential the Effect transport reads per request: a token or an Effect that yields one. */
export type NodeApiEffectCredential =
  Effect.Effect<string, unknown> | NodeApiCredential;

/** The Node API transport options with a credential an Effect program may read. */
export type NodeApiEffectTransportOptions = Omit<
  NodeApiTransportOptions,
  "credential"
> & {
  readonly credential: NodeApiEffectCredential;
};

type NodeApiTransportErrorReason =
  | "cancelled"
  | "deadline_exceeded"
  | "invalid_response"
  | "outcome_unknown"
  | "saturated"
  | "transport_failure";

class NodeApiTransportError extends Data.TaggedError("NodeApiTransportError")<{
  readonly message: string;
  readonly reason: NodeApiTransportErrorReason;
}> {}

const transportError = (
  reason: NodeApiTransportErrorReason,
  message: string,
): NodeApiTransportError => new NodeApiTransportError({ message, reason });

const CLIENT_ERROR_CODES = new Map<
  NodeApiTransportErrorReason,
  MaiaClientError["code"]
>([
  ["cancelled", "cancelled"],
  ["deadline_exceeded", "deadline_exceeded"],
  ["invalid_response", "invalid_response"],
  ["outcome_unknown", "outcome_unknown"],
  ["saturated", "saturated"],
  ["transport_failure", "transport_failure"],
]);

/** The public error for a transport failure; an aborted caller signal reports cancellation. */
export const toClientError = (
  error: unknown,
  signal?: AbortSignal,
): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  if (signal?.aborted === true) {
    return new MaiaClientError(
      "cancelled",
      "The Maia Node API request was cancelled.",
      { cause: error },
    );
  }
  if (error instanceof NodeApiTransportError) {
    const code = CLIENT_ERROR_CODES.get(error.reason) ?? "transport_failure";
    return new MaiaClientError(code, error.message, { cause: error });
  }
  return new MaiaClientError(
    "transport_failure",
    "The Maia Node API transport failed.",
    { cause: error },
  );
};

const invalidOptions = () =>
  transportError(
    "transport_failure",
    "The Maia Node API transport options are invalid.",
  );

/**
 * A Session or pairing credential stands alone: it never carries an Invocation
 * attachment or a coordinator mark, and neither does a coordinator.
 */
const requireSingleAuthority = (options: NodeApiEffectTransportOptions) =>
  (options.authorizationScheme !== undefined &&
    options.authorizationScheme !== "bearer" &&
    (options.invocationAuthentication !== undefined ||
      options.principal !== undefined)) ||
  (options.principal !== undefined &&
    options.invocationAuthentication !== undefined)
    ? Effect.fail(invalidOptions())
    : Effect.succeed(options);

const parseOptions = (options: NodeApiEffectTransportOptions) =>
  Effect.try({
    catch: invalidOptions,
    try: () => ({
      authorizationScheme: options.authorizationScheme ?? "bearer",
      credential: options.credential,
      // A reach origin takes the plain operator bearer and a pairing credential; every other credential stays on loopback.
      endpoint: (options.authorizationScheme === "session" ||
      options.principal !== undefined ||
      options.invocationAuthentication !== undefined
        ? nodeApiLoopbackEndpointSchema
        : nodeApiEndpointSchema
      ).parse(options.endpoint),
      fetch: options.fetch ?? platformFetch(),
      ...(options.principal === undefined
        ? {}
        : { principal: options.principal }),
      ...(options.invocationAuthentication === undefined
        ? {}
        : {
            invocationAuthentication:
              nodeApiInvocationAuthenticationSchema.parse(
                options.invocationAuthentication,
              ),
          }),
    }),
  });

const validateCredential = (token: string) =>
  Effect.try({
    catch: () =>
      transportError(
        "transport_failure",
        "The Maia Node API credential is invalid.",
      ),
    try: () =>
      nodeApiAuthenticationSchema.parse({
        scheme: "maia.node.bearer/v1",
        token,
      }).token,
  });

const credentialUnavailable = () =>
  transportError(
    "transport_failure",
    "The Maia Node API credential is unavailable.",
  );

const readCredentialSource = (
  credential: NodeApiEffectCredential,
): Effect.Effect<string, NodeApiTransportError> => {
  if (typeof credential === "string") return Effect.succeed(credential);
  return Effect.isEffect(credential)
    ? Effect.mapError(credential, credentialUnavailable)
    : Effect.tryPromise({ catch: credentialUnavailable, try: credential });
};

/** The validated bearer token, read once per request. */
export const resolveCredential = (credential: NodeApiEffectCredential) =>
  readCredentialSource(credential).pipe(Effect.flatMap(validateCredential));

type BodyState = { offset: number };

const responseTooLarge = () =>
  new TypeError("Response body exceeds its resource limit.");

const decodeBody = (bytes: Uint8Array, state: BodyState) =>
  Effect.try({
    catch: (error) => error,
    try: () => {
      if (state.offset === 0) throw new TypeError("Response body is empty.");
      return new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, state.offset),
      );
    },
  });

const readBodyChunks = (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  bytes: Uint8Array,
  state: BodyState,
): Effect.Effect<string, unknown> =>
  Effect.tryPromise({ catch: (error) => error, try: () => reader.read() }).pipe(
    Effect.flatMap((next) => {
      if (next.done) return decodeBody(bytes, state);
      if (state.offset + next.value.byteLength > bytes.byteLength) {
        return Effect.tryPromise({
          catch: (error) => error,
          try: () => reader.cancel("response_too_large"),
        }).pipe(Effect.andThen(Effect.fail(responseTooLarge())));
      }
      bytes.set(next.value, state.offset);
      state.offset += next.value.byteLength;
      return readBodyChunks(reader, bytes, state);
    }),
  );

/** Reads at most the Node API body limit; interruption cancels the stream. */
const readBoundedBody = (body: ReadableStream<Uint8Array>) =>
  Effect.acquireUseRelease(
    Effect.try({ catch: (error) => error, try: () => body.getReader() }),
    (reader) =>
      readBodyChunks(reader, new Uint8Array(MAX_NODE_API_BODY_BYTES), {
        offset: 0,
      }).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            void reader.cancel().catch(() => false);
          }),
        ),
      ),
    (reader) =>
      Effect.sync(() => {
        reader.releaseLock();
      }),
  );

const hasOversizedContentLength = (response: Response): boolean => {
  const raw = response.headers.get("content-length");
  if (raw === null || !/^\d+$/u.test(raw)) return false;
  return Number(raw) > MAX_NODE_API_BODY_BYTES;
};

const readBoundedResponse = (response: Response) =>
  (hasOversizedContentLength(response) || response.body === null
    ? Effect.fail(responseTooLarge())
    : readBoundedBody(response.body)
  ).pipe(
    Effect.mapError(() =>
      transportError(
        "invalid_response",
        "The Maia Node API response could not be read within its limits.",
      ),
    ),
  );

const validateResponseMetadata = (
  response: Response,
): Effect.Effect<void, NodeApiTransportError> => {
  if (response.redirected || response.url === "") {
    return Effect.fail(
      transportError(
        "invalid_response",
        "The Maia Node API returned an invalid HTTP response.",
      ),
    );
  }
  const contentType = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim();
  return contentType === NODE_API_JSON_CONTENT_TYPE
    ? Effect.void
    : Effect.fail(
        transportError(
          "invalid_response",
          "The Maia Node API returned an unsupported response type.",
        ),
      );
};

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const decodeResponseBody = (body: string) =>
  decodeJson(body).pipe(
    Effect.flatMap((value) =>
      Effect.try({
        catch: (error) => error,
        try: (): NodeApiHttpResponse => nodeApiHttpResponseSchema.parse(value),
      }),
    ),
    Effect.mapError(() =>
      transportError(
        "invalid_response",
        "The Maia Node API response failed runtime validation.",
      ),
    ),
  );

// Node answers these before it reads a request identity, so the answer has no
// correlation: a failed authentication, or a request past its connection
// limit, its body limit or its protocol version that never ran.
const uncorrelatedRejection = (
  status: number,
  error: ProtocolError,
): string | undefined => {
  if (status === 401 && error.code === "authentication_failed")
    return "The Maia Node API rejected authentication.";
  if (
    status === 429 &&
    error.code === "saturated" &&
    error.saturation === "admission"
  )
    return "The Maia Node API refused the request at its connection limit.";
  if (status === 413 && error.code === "frame_too_large")
    return "The Maia Node API refused a request past its body limit.";
  if (status === 426 && error.code === "protocol_incompatible")
    return "The Maia Node API refused the request's protocol version.";
  return undefined;
};

const READ_METHODS: ReadonlySet<string> = new Set(
  MAIA_FEATURE_OPERATIONS.filter(({ policy }) => policy.risk === "read").map(
    ({ method }) => method,
  ),
);

const isRead = ({ payload }: ProtocolRequestEnvelope<unknown>): boolean =>
  typeof payload === "object" &&
  payload !== null &&
  "method" in payload &&
  typeof payload.method === "string" &&
  READ_METHODS.has(payload.method);

/**
 * An answer the client cannot read: a read ran nothing to reconcile, so it
 * stays an invalid response, while a sent mutation may have committed.
 */
const unreadableAnswer =
  (envelope: ProtocolRequestEnvelope<unknown>) =>
  (error: NodeApiTransportError): NodeApiTransportError =>
    isRead(envelope) ? error : dispatchFailure(true);

/**
 * A request this client built from its own contract and validated, which the
 * Node refused as a frame it cannot read (`frame_invalid`, before it read the
 * request's identity, so nothing ran): the two run different contracts under
 * one protocol version, such as a dev client and a release Node. The SDK
 * builds the answer and marks it synthetic.
 */
const CONTRACT_MISMATCH =
  "The Maia Node refused a request this client built from its own contract: they run different builds of Maia. Update the client or the Node so both run the same release.";

const contractMismatch = (status: number, error: ProtocolError) =>
  status === 400 && error.code === "frame_invalid"
    ? new MaiaClientError("remote_error", CONTRACT_MISMATCH, {
        remoteError: {
          code: "protocol_incompatible",
          message: CONTRACT_MISMATCH,
          retryable: false,
        },
        synthetic: true,
      })
    : undefined;

const decodeHttpResponse = Effect.fn("NodeApiTransport.decodeResponse")(
  function* (
    response: Response,
    requestUrl: string,
    envelope: ProtocolRequestEnvelope<unknown>,
  ) {
    const decoded = yield* validateResponseMetadata(response).pipe(
      Effect.andThen(readBoundedResponse(response)),
      Effect.flatMap(decodeResponseBody),
      Effect.mapError(unreadableAnswer(envelope)),
    );
    const { correlationId, payload } = decoded;
    if (
      !payload.ok &&
      response.url === requestUrl &&
      correlationId === undefined
    ) {
      // Preserve that HTTP rejection without inventing correlation or an
      // operation receipt.
      const message = uncorrelatedRejection(response.status, payload.error);
      if (message !== undefined)
        return yield* Effect.fail(
          new MaiaClientError("remote_error", message, {
            remoteError: payload.error,
          }),
        );
      const mismatch = contractMismatch(response.status, payload.error);
      if (mismatch !== undefined) return yield* Effect.fail(mismatch);
    }
    return decoded;
  },
);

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

const dispatchFailure = (dispatched: boolean): NodeApiTransportError =>
  dispatched
    ? transportError(
        "outcome_unknown",
        "The Maia Node API request outcome is unknown.",
      )
    : transportError(
        "transport_failure",
        "The Maia Node API request could not be dispatched.",
      );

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
