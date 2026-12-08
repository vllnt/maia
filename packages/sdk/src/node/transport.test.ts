import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_BODY_BYTES,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { classifyClientError, MaiaClientError } from "../index.js";

import { createNodeApiClient } from "./transport.js";

const messageId = "request_http_rejection";
const remoteError = {
  code: "authentication_failed",
  message: "Node API bearer authentication failed.",
  retryable: false,
} as const;
const saturated = {
  code: "saturated",
  message: "The Node API connection limit was reached.",
  retryable: true,
  saturation: "admission",
} as const;
const hostRefusal = {
  code: "saturated",
  message:
    "Host disk headroom refused: measured 2.91 % free; required >= 10 % free (node.min_disk_free_percent).",
  resource: "disk",
  retryable: true,
  saturation: "host",
} as const;
const refusal = (correlationId?: string, error: object = saturated) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response",
  messageId: "response_http_rejection",
  payload: { error, ok: false },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});
const rejection = (
  correlationId?: string,
  code: string = remoteError.code,
) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response",
  messageId: "response_http_rejection",
  payload: { error: { ...remoteError, code }, ok: false },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});
const success = (correlationId?: string) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response",
  messageId: "response_http_rejection",
  payload: { ok: true, result: { accepted: true, method: "node.shutdown" } },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

type ResponseCase = {
  readonly body: string;
  readonly contentLength?: number;
  readonly contentType?: string;
  readonly redirected?: boolean;
  readonly status: number;
  readonly url?: ((origin: string) => string) | string;
};

const acquireServer = (options: ResponseCase) =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        createServer((_request, response) => {
          response.shouldKeepAlive = false;
          response.writeHead(options.status, [
            "content-length",
            String(options.contentLength ?? Buffer.byteLength(options.body)),
            "content-type",
            options.contentType ?? "application/json",
          ]);
          // Reject without reading the request body, as the Node authentication boundary does.
          response.end(options.body);
        }),
      ),
      (value) =>
        Effect.callback<true, Error>((resume) => {
          value.closeAllConnections();
          value.close((error) => {
            resume(
              error === undefined ? Effect.succeed(true) : Effect.fail(error),
            );
          });
        }).pipe(Effect.orDie),
    );
    yield* Effect.callback<true, Error>((resume) => {
      const onError = (error: Error): void => {
        resume(Effect.fail(error));
      };
      server.once("error", onError);
      server.listen({ host: "127.0.0.1", port: 0 }, () => {
        resume(Effect.succeed(true));
      });
      return Effect.sync(() => {
        server.off("error", onError);
      });
    });
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("Missing HTTP fixture port.");
    return `http://127.0.0.1:${String(address.port)}`;
  });

const requestFailure = (options: ResponseCase) =>
  Effect.gen(function* () {
    const origin = yield* acquireServer(options);
    const client = createNodeApiClient({
      credential: Buffer.alloc(32, 17).toString("base64url"),
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin,
        transport: "http-websocket",
      },
      // Corrupt returned metadata in negative platform-adapter cases; network I/O stays loopback.
      fetch: (input, init) =>
        fetch(input, init).then((response) => {
          if (options.url !== undefined)
            Object.defineProperty(response, "url", {
              value:
                typeof options.url === "string"
                  ? options.url
                  : options.url(origin),
            });
          if (options.redirected !== undefined)
            Object.defineProperty(response, "redirected", {
              value: options.redirected,
            });
          return response;
        }),
    });
    const failure = yield* Effect.tryPromise({
      catch: (cause) => cause,
      try: (signal) => client.shutdown({ messageId, signal }),
    }).pipe(Effect.flip);
    assert.ok(failure instanceof MaiaClientError);
    return failure;
  });

void test("preserves an uncorrelated HTTP authentication rejection without inventing correlation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* requestFailure({
        body: JSON.stringify(rejection()),
        status: 401,
      });
      assert.equal(error.code, "remote_error");
      assert.equal(error.message, "The Maia Node API rejected authentication.");
      assert.deepEqual(error.remoteError, remoteError);
      // The Node refused the credential: the SDK denies the mutation, never retries it or reports it unknown.
      assert.deepEqual(classifyClientError(error, { mutation: true }), {
        _tag: "MaiaError",
        code: "authentication_failed",
        kind: "denied",
        retryable: false,
      });
    }).pipe(Effect.scoped),
  ));

void test("reports an uncorrelated HTTP admission refusal as a definite remote error", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* requestFailure({
        body: JSON.stringify(refusal()),
        status: 429,
      });
      assert.equal(error.code, "remote_error");
      assert.equal(
        error.message,
        "The Maia Node API refused the request at its connection limit.",
      );
      assert.deepEqual(error.remoteError, saturated);
      // The Node never ran the request: a mutation gets a refusal, not an unknown outcome.
      assert.deepEqual(classifyClientError(error, { mutation: true }), {
        _tag: "MaiaError",
        code: "saturated",
        kind: "refused",
        message: saturated.message,
        retryable: true,
        saturation: "admission",
      });
    }).pipe(Effect.scoped),
  ));

void test("names an uncorrelated frame_invalid refusal as a Node on another contract, and a mutation as refused, not unknown", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* requestFailure({
        body: JSON.stringify(rejection(undefined, "frame_invalid")),
        status: 400,
      });
      assert.equal(error.code, "remote_error");
      assert.equal(error.synthetic, true);
      assert.match(error.message, /they run different builds of Maia/u);
      assert.equal(error.remoteError?.code, "protocol_incompatible");
      // The Node refused the frame before it read the request: nothing ran.
      assert.deepEqual(
        classifyClientError(error, { mutation: true }).kind,
        classifyClientError(error, { mutation: false }).kind,
      );
      assert.notEqual(
        classifyClientError(error, { mutation: true }).kind,
        "outcome_unknown",
      );
    }).pipe(Effect.scoped),
  ));

const correlationCases = [
  {
    body: rejection("another_request"),
    name: "explicitly mismatched error",
    status: 401,
  },
  {
    body: refusal("another_request"),
    name: "explicitly mismatched admission refusal",
    status: 429,
  },
  {
    body: refusal(undefined, { ...saturated, saturation: "account" }),
    name: "account saturation",
    status: 429,
  },
  {
    body: refusal(undefined, hostRefusal),
    name: "host saturation",
    status: 429,
  },
  {
    body: refusal(undefined, remoteError),
    name: "different code on the saturation status",
    status: 429,
  },
  {
    body: refusal(),
    name: "admission refusal on a different HTTP status",
    status: 503,
  },
  {
    body: refusal(),
    name: "admission refusal from a different response path",
    status: 429,
    url: (origin: string) => `${origin}/other`,
  },
  {
    body: rejection(undefined, "saturated"),
    name: "different error code",
    status: 401,
  },
  { body: rejection(), name: "HTTP success with an error body", status: 200 },
  { body: rejection(), name: "different HTTP rejection status", status: 403 },
  {
    body: rejection("another_request", "frame_invalid"),
    name: "correlated frame refusal",
    status: 400,
  },
  {
    body: rejection(undefined, "frame_invalid"),
    name: "frame refusal on a different HTTP status",
    status: 403,
  },
  { body: success(), name: "uncorrelated success", status: 200 },
  { body: success("another_request"), name: "mismatched success", status: 200 },
  {
    body: success(),
    name: "success body on authentication status",
    status: 401,
  },
  {
    body: rejection(),
    name: "different response authority",
    status: 401,
    url: "http://127.0.0.1:1/api/v1/operations",
  },
  {
    body: rejection(),
    name: "different response path",
    status: 401,
    url: (origin: string) => `${origin}/other`,
  },
] as const;
correlationCases.forEach(({ body, name, ...options }) => {
  void test(`retains correlation checks for ${name}`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* requestFailure({
          ...options,
          body: JSON.stringify(body),
        });
        assert.equal(error.code, "correlation_mismatch");
        assert.equal(error.remoteError, undefined);
      }).pipe(Effect.scoped),
    ));
});

void test("keeps correlated authentication rejections on the neutral client error path", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* requestFailure({
        body: JSON.stringify(rejection(messageId)),
        status: 401,
      });
      assert.equal(error.code, "remote_error");
      assert.equal(error.message, remoteError.message);
      assert.deepEqual(error.remoteError, remoteError);
    }).pipe(Effect.scoped),
  ));

void test("keeps correlated admission refusals on the neutral client error path", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* requestFailure({
        body: JSON.stringify(refusal(messageId)),
        status: 429,
      });
      assert.equal(error.code, "saturated");
      assert.equal(error.message, saturated.message);
      assert.deepEqual(error.remoteError, saturated);
    }).pipe(Effect.scoped),
  ));

void test("reads a correlated host refusal as the Node's refusal, its host and resource in fields", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* requestFailure({
        body: JSON.stringify(refusal(messageId, hostRefusal)),
        status: 429,
      });
      assert.deepEqual(error.remoteError, hostRefusal);
      assert.deepEqual(classifyClientError(error, { mutation: true }), {
        _tag: "MaiaError",
        code: "saturated",
        kind: "refused",
        message: hostRefusal.message,
        resource: "disk",
        retryable: true,
        saturation: "host",
      });
    }).pipe(Effect.scoped),
  ));

const unknownCases: readonly (ResponseCase & { readonly name: string })[] = [
  { body: "{", name: "malformed JSON", status: 401 },
  {
    body: JSON.stringify({ ...rejection(), protocolVersion: "unsupported" }),
    name: "invalid envelope",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    contentLength: MAX_NODE_API_BODY_BYTES + 1,
    name: "oversized body",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    contentLength: Buffer.byteLength(JSON.stringify(rejection())) + 1,
    name: "truncated body",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    contentType: "text/plain",
    name: "non-JSON response",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    name: "redirected response",
    redirected: true,
    status: 401,
  },
];
unknownCases.forEach(({ name, ...options }) => {
  void test(`preserves unknown shutdown outcome for ${name}`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* requestFailure(options);
        assert.equal(error.code, "outcome_unknown");
        assert.equal(error.remoteError, undefined);
      }).pipe(Effect.scoped),
    ));
});
