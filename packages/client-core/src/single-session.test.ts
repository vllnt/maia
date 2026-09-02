import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  MAX_VOICE_PROPOSAL_BYTES,
  REALTIME_GATEWAY_URL,
  SingleSessionClientError,
  validateRealtimeSetup,
  validateVoiceProposal,
} from "./single-session.js";

const validSetup = {
  expiresAt: 1060,
  token: "vcst_0123456789abcdefghijklmnop",
  tools: [],
  url: REALTIME_GATEWAY_URL,
} as const;

void test("voice proposals preserve their exact bounded text", async () => {
  const input = { body: "  Keep the intentional spacing.  " };
  assert.deepEqual(
    await Effect.runPromise(validateVoiceProposal(input)),
    input,
  );
});

void test("voice proposals reject empty and oversized text", async () => {
  await Promise.all(
    [{ body: "   " }, { body: "x".repeat(MAX_VOICE_PROPOSAL_BYTES + 1) }].map(
      async (input) => {
        const error = await Effect.runPromise(
          Effect.flip(validateVoiceProposal(input)),
        );
        assert.ok(error instanceof SingleSessionClientError);
        assert.equal(error.capability, "voice.proposal");
      },
    ),
  );
});

void test("realtime setup accepts only the exact short-lived Gateway boundary", async () => {
  assert.deepEqual(
    await Effect.runPromise(validateRealtimeSetup(validSetup, 1000)),
    validSetup,
  );
  await Promise.all(
    [
      { ...validSetup, token: "long_lived_gateway_key" },
      { ...validSetup, tools: [{ name: "shell" }] },
      { ...validSetup, expiresAt: 2000 },
      { token: validSetup.token, tools: [], url: validSetup.url },
      { ...validSetup, url: "wss://example.com/realtime" },
      { ...validSetup, url: `${validSetup.url}&unexpected=true` },
      { ...validSetup, apiKey: "must-not-cross-the-boundary" },
    ].map(async (value) => {
      const error = await Effect.runPromise(
        Effect.flip(validateRealtimeSetup(value, 1000)),
      );
      assert.equal(error.reason, "protocol_rejected");
    }),
  );
});
