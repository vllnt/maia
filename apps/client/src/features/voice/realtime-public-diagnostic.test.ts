import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyRealtimeError } from "./realtime-public-diagnostic.ts";

void test("normalized provider errors preserve only allowlisted code and parameter", () => {
  assert.deepEqual(
    classifyRealtimeError({
      code: "unsupported_parameter",
      message: "Unknown parameter: 'session.output_modalities'. private echo",
    }),
    { code: "unsupported_parameter", parameter: "session.output_modalities" },
  );
  assert.deepEqual(
    classifyRealtimeError({
      message: "Invalid value: 'private user text'.",
      raw: {
        error: {
          code: "invalid_value",
          param: "session.audio.output.voice",
          type: "invalid_request_error",
        },
      },
    }),
    { code: "invalid_value", parameter: "session.audio.output.voice" },
  );
});

void test("unknown errors and provider echoes cannot enter public diagnostics", () => {
  [
    "Bearer secret",
    "user says rate_limit_error session.tools",
    "Unknown parameter: 'session.tools.secret'",
    "x".repeat(10_000),
  ].forEach((message) => {
    const result = classifyRealtimeError({
      code: "private-code",
      message,
      raw: { error: { param: "private-input" } },
    });
    assert.equal(result.parameter, undefined);
    assert.ok(
      result.code === "provider_error" ||
        result.code === "unsupported_parameter",
    );
    assert.ok(JSON.stringify(result).length < 100);
  });
});

void test("authentication, quota and invalid request categories use fixed labels", () => {
  (
    [
      "authentication_error",
      "invalid_api_key",
      "rate_limit_exceeded",
      "rate_limit_error",
      "invalid_request_error",
    ] as const
  ).forEach((code) => {
    assert.deepEqual(classifyRealtimeError({ code, message: "private" }), {
      code,
    });
  });
  assert.deepEqual(
    classifyRealtimeError({
      raw: { error: { type: "invalid_request_error" } },
    }),
    { code: "invalid_request_error" },
  );
  assert.deepEqual(
    classifyRealtimeError({
      message: "Unknown parameter: 'session.output_modalities'.",
    }),
    { code: "unsupported_parameter", parameter: "session.output_modalities" },
  );
});
