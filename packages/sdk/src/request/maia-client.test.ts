import assert from "node:assert/strict";
import test from "node:test";

import * as Schema from "effect/Schema";

import {
  type CancellationSignal,
  createMaiaClient,
  createRuntimeSchema,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  type MaiaTransport,
} from "../index.js";

const isClientError =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

const runtimeSchema = <TSchema extends Schema.ConstraintDecoder<unknown>>(
  schema: TSchema,
) =>
  createRuntimeSchema(
    Schema.decodeUnknownSync(schema, {
      errors: "all",
      onExcessProperty: "error",
    }),
  );

const inputSchema = runtimeSchema(
  Schema.Struct({ action: Schema.Literal("ping") }),
);
const outputSchema = runtimeSchema(Schema.Struct({ ready: Schema.Boolean }));

const request = {
  inputSchema: { parse: inputSchema.parse },
  messageId: "request_01",
  outputSchema: { parse: outputSchema.parse },
  payload: { action: "ping" },
} as const;

void test("validates a request and response through an in-memory transport", async () => {
  let capturedMessageId: string | undefined;
  const transport: MaiaTransport = {
    request(envelope) {
      capturedMessageId = envelope.messageId;

      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_01",
        payload: { ok: true, result: { ready: true } },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  };
  const client = createMaiaClient(transport);

  assert.deepEqual(await client.request(request), { ready: true });
  assert.equal(capturedMessageId, "request_01");
});

void test("validates input and identifiers before calling transport", async () => {
  let callCount = 0;
  const client = createMaiaClient({
    request() {
      callCount += 1;
      return Promise.reject(new Error("must not be called"));
    },
  });

  await assert.rejects(
    client.request({ ...request, payload: { action: "invalid" } as never }),
    (error) =>
      isClientError("invalid_request")(error) &&
      error instanceof MaiaClientError &&
      /^The Maia request failed runtime validation: Expected .*\["action"\]\.$/u.test(
        error.message,
      ),
  );
  await assert.rejects(
    client.request({ ...request, messageId: "invalid message id" }),
    isClientError("invalid_request"),
  );
  assert.equal(callCount, 0);
});

void test("rejects malformed, mismatched, and invalid in-memory responses", async () => {
  const malformedClient = createMaiaClient({
    request() {
      return Promise.resolve({ ready: true });
    },
  });
  const mismatchedClient = createMaiaClient({
    request() {
      return Promise.resolve({
        correlationId: "another_request",
        kind: "response",
        messageId: "response_02",
        payload: { ok: true, result: { ready: true } },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const invalidOutputClient = createMaiaClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_03",
        payload: { ok: true, result: { ready: "yes" } },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(
    malformedClient.request(request),
    isClientError("invalid_response"),
  );
  await assert.rejects(
    mismatchedClient.request(request),
    isClientError("correlation_mismatch"),
  );
  await assert.rejects(
    invalidOutputClient.request(request),
    isClientError("invalid_response"),
  );
});

void test("surfaces a structured error from an in-memory transport", async () => {
  const client = createMaiaClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_04",
        payload: {
          error: {
            code: "not_supported",
            message: "This operation is not implemented.",
            retryable: false,
          },
          ok: false,
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(client.request(request), (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "remote_error");
    assert.equal(error.remoteError?.code, "not_supported");
    return true;
  });
});

(["deadline_exceeded", "outcome_unknown", "saturated"] as const).forEach(
  (code) => {
    void test(`preserves the ${code} local-node category`, async () => {
      const client = createMaiaClient({
        request(envelope) {
          return Promise.resolve({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: `response_${code}`,
            payload: {
              error: {
                code,
                message: "The bounded operation did not complete.",
                retryable: code !== "outcome_unknown",
              },
              ok: false,
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          });
        },
      });

      await assert.rejects(client.request(request), (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, code);
        assert.equal(error.remoteError?.code, code);
        return true;
      });
    });
  },
);

void test("keeps what a saturated answer says is full, as a bridge or HTTP relays it", async () => {
  const kinds = await Promise.all(
    (["admission", "account"] as const).map((saturation) =>
      createMaiaClient({
        request(envelope) {
          return Promise.resolve({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: `response_${saturation}`,
            payload: {
              error: {
                code: "saturated",
                message: "Full.",
                retryable: true,
                saturation,
              },
              ok: false,
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          });
        },
      })
        .request(request)
        .then(
          () => "settled",
          (error: unknown) =>
            error instanceof MaiaClientError
              ? error.remoteError?.saturation
              : "other",
        ),
    ),
  );
  assert.deepEqual(kinds, ["admission", "account"]);
});

void test("wraps failures and forwards cancellation to in-memory transport", async () => {
  const signal: CancellationSignal = new AbortController().signal;
  let capturedSignal: CancellationSignal | undefined;
  const client = createMaiaClient({
    request(_envelope, options) {
      capturedSignal = options?.signal;
      return Promise.reject(new Error("offline"));
    },
  });

  await assert.rejects(
    client.request({ ...request, signal }),
    isClientError("transport_failure"),
  );
  assert.equal(capturedSignal, signal);
});

void test("fails cancelled requests before invoking the transport", async () => {
  const controller = new AbortController();
  controller.abort();
  let callCount = 0;
  const client = createMaiaClient({
    request() {
      callCount += 1;
      return Promise.reject(new Error("must not be called"));
    },
  });

  await assert.rejects(
    client.request({ ...request, signal: controller.signal }),
    isClientError("cancelled"),
  );
  assert.equal(callCount, 0);
});
