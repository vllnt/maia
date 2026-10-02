import { Buffer } from "node:buffer";

import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { VoicePiRelayDispatch } from "./effect.js";

const RELAY_PATH = "/api/v1/maia/session-relay";
const MAXIMUM_RESPONSE_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 5000;
const TOKEN_PATTERN = /^[\u0021-\u007E]{16,2048}$/u;

export type PiRelayCredential = {
  readonly bearerToken: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

export type PiRelayHttpAdapterInput = {
  readonly acquireCredential: (
    dispatch: VoicePiRelayDispatch,
  ) => Effect.Effect<PiRelayCredential, NodeRuntimeError>;
  readonly endpoint: string;
  readonly fetch?: typeof globalThis.fetch;
};

const receiptSchema = Schema.Struct({
  createdAt: Schema.String,
  delivery: Schema.Literal("agent_turn"),
  messageId: Schema.String,
  principalId: Schema.String,
  receiptId: Schema.String,
  schemaVersion: Schema.Literal(1),
  sessionId: Schema.String,
  state: Schema.Literals(["queued", "delivered", "processed"]),
  threadId: Schema.String,
  workspaceId: Schema.String,
});
const successEnvelopeSchema = Schema.Struct({
  apiVersion: Schema.Literal("v1"),
  catalogDigest: Schema.String,
  data: receiptSchema,
  ok: Schema.Literal(true),
  requestId: Schema.String,
});
const decodeSuccessEnvelope = Schema.decodeUnknownSync(successEnvelopeSchema);

const invalidEndpoint = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The Pi relay endpoint must be an unauthenticated loopback HTTP origin.",
  );

const parseEndpoint = (value: string): URL => {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw invalidEndpoint();
  }
  const loopback =
    endpoint.hostname === "127.0.0.1" || endpoint.hostname === "[::1]";
  if (
    endpoint.protocol !== "http:" ||
    !loopback ||
    endpoint.username !== "" ||
    endpoint.password !== "" ||
    (endpoint.pathname !== "/" && endpoint.pathname !== RELAY_PATH) ||
    endpoint.search !== "" ||
    endpoint.hash !== ""
  )
    throw invalidEndpoint();
  endpoint.pathname = RELAY_PATH;
  return endpoint;
};

const requireCredential = (
  credential: PiRelayCredential,
  dispatch: VoicePiRelayDispatch,
): PiRelayCredential => {
  if (
    credential.workspaceId !== dispatch.workspaceId ||
    credential.sessionId !== dispatch.sessionId ||
    !TOKEN_PATTERN.test(credential.bearerToken)
  )
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The Pi relay credential is invalid or bound to another target.",
    );
  return credential;
};

type ResponseReadState = {
  readonly chunks: readonly Buffer[];
  readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly total: number;
};

const readResponsePart = async (state: ResponseReadState): Promise<Buffer> => {
  const part = await state.reader.read();
  if (part.done) return Buffer.concat(state.chunks, state.total);
  const total = state.total + part.value.byteLength;
  if (total > MAXIMUM_RESPONSE_BYTES) {
    await state.reader.cancel();
    throw new Error("response_too_large");
  }
  return readResponsePart({
    chunks: [...state.chunks, Buffer.from(part.value)],
    reader: state.reader,
    total,
  });
};

const readBoundedBytes = (body: ReadableStream<Uint8Array>): Promise<Buffer> =>
  readResponsePart({ chunks: [], reader: body.getReader(), total: 0 });

const readBoundedJson = async (response: Response): Promise<unknown> => {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAXIMUM_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error("response_too_large");
  }
  if (!response.body) throw new Error("response_body_missing");
  const bytes = await readBoundedBytes(response.body);
  return JSON.parse(bytes.toString("utf8")) as unknown;
};

type RelayHttpInput = {
  readonly credential: PiRelayCredential;
  readonly dispatch: VoicePiRelayDispatch;
  readonly endpoint: URL;
  readonly fetch: typeof globalThis.fetch;
};

const requestInit = (
  input: RelayHttpInput,
  interruptionSignal: AbortSignal,
): RequestInit => {
  const headers = new Headers();
  headers.set("authorization", `Bearer ${input.credential.bearerToken}`);
  headers.set("content-type", "application/json");
  headers.set("idempotency-key", input.dispatch.commandId);
  return {
    body: JSON.stringify({
      apiVersion: "v1",
      idempotencyKey: input.dispatch.commandId,
      message: input.dispatch.body,
      requestId: input.dispatch.commandId,
      sessionId: input.dispatch.sessionId,
      workspaceId: input.dispatch.workspaceId,
    }),
    headers,
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([
      interruptionSignal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]),
  };
};

const dispatchRequest = async (
  input: RelayHttpInput,
  interruptionSignal: AbortSignal,
) => {
  const response = await input.fetch(
    input.endpoint,
    requestInit(input, interruptionSignal),
  );
  if (!response.ok) throw new Error(`relay_http_${String(response.status)}`);
  const envelope = decodeSuccessEnvelope(await readBoundedJson(response));
  if (
    envelope.requestId !== input.dispatch.commandId ||
    envelope.data.workspaceId !== input.dispatch.workspaceId ||
    envelope.data.sessionId !== input.dispatch.sessionId
  )
    throw new Error("receipt_correlation_mismatch");
};

const executeDispatch = (input: RelayHttpInput) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "transport_failed",
        "The authenticated Pi relay request failed.",
        true,
      ),
    try: (signal) => dispatchRequest(input, signal),
  });

export const makePiRelayHttpAdapter = (
  input: PiRelayHttpAdapterInput,
): {
  readonly dispatch: (
    dispatch: VoicePiRelayDispatch,
  ) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
} => {
  const endpoint = parseEndpoint(input.endpoint);
  const fetchImplementation = input.fetch ?? globalThis.fetch;
  return {
    dispatch: (dispatch) =>
      input.acquireCredential(dispatch).pipe(
        Effect.map((credential) => requireCredential(credential, dispatch)),
        Effect.flatMap((credential) =>
          executeDispatch({
            credential,
            dispatch,
            endpoint,
            fetch: fetchImplementation,
          }),
        ),
        Effect.as({ acknowledged: true as const }),
      ),
  };
};
