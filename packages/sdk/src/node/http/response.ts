import {
  MAX_NODE_API_BODY_BYTES,
  NODE_API_JSON_CONTENT_TYPE,
  type NodeApiHttpResponse,
  nodeApiHttpResponseSchema,
  type ProtocolError,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { MaiaClientError } from "../../request/index.js";

import {
  dispatchFailure,
  type NodeApiTransportError,
  transportError,
} from "./failure.js";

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

export const decodeHttpResponse = Effect.fn("NodeApiTransport.decodeResponse")(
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
