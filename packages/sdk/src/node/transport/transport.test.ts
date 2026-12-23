import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import {
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { classifyClientError, MaiaClientError } from "../../index.js";

import {
  correlationCases,
  hostRefusal,
  invalidReadCases,
  messageId,
  refusal,
  rejection,
  remoteError,
  type ResponseCase,
  saturated,
  uncorrelatedRefusals,
  unknownCases,
} from "./testing/response-fixture.js";
import { createNodeApiClient } from "./transport.js";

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

type Client = ReturnType<typeof createNodeApiClient>;

const shutdown = (client: Client, signal: AbortSignal) =>
  client.shutdown({ messageId, signal });

const requestFailure = (
  options: ResponseCase,
  call: (client: Client, signal: AbortSignal) => Promise<unknown> = shutdown,
) =>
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
      try: (signal) => call(client, signal),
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

const readFailure = (options: ResponseCase) =>
  requestFailure(options, (client, signal) =>
    client.status({ messageId, signal }),
  );

invalidReadCases.forEach(({ name, ...options }) => {
  void test(`reports ${name} on a read as an invalid response, not an unknown outcome`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* readFailure(options);
        assert.equal(error.code, "invalid_response");
        assert.equal(error.remoteError, undefined);
      }).pipe(Effect.scoped),
    ));
});

uncorrelatedRefusals.forEach(({ code, message, status }) => {
  void test(`keeps the Node's ${code} on an uncorrelated HTTP ${String(status)}, and a mutation refused, not unknown`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* requestFailure({
          body: JSON.stringify(
            refusal(undefined, { code, message, retryable: false }),
          ),
          status,
        });
        assert.equal(error.code, "remote_error");
        assert.equal(error.remoteError?.code, code);
        assert.notEqual(
          classifyClientError(error, { mutation: true }).kind,
          "outcome_unknown",
        );
      }).pipe(Effect.scoped),
    ));
});
