import assert from "node:assert/strict";
import test from "node:test";

import { MAX_MAIA_AUTH_PROVIDERS, parseMaiaAuthFile } from "./maia-auth.js";

const file = (value: unknown): string => JSON.stringify(value);

void test("parses every credential shape Pi writes", () => {
  const auth = parseMaiaAuthFile(
    file({
      ["amazon-bedrock"]: {
        env: { ["AWS_REGION"]: "eu-west-3" },
        type: "api_key",
      },
      ["google-vertex"]: { type: "api_key" },
      openrouter: {
        access: "sk-or-test",
        expires: Number.MAX_SAFE_INTEGER,
        refresh: "",
        type: "oauth",
      },
      ["vercel-ai-gateway"]: { key: " vck_test_key \n", type: "api_key" },
    }),
  );
  assert.deepEqual(auth["google-vertex"], { type: "api_key" });
  assert.deepEqual(auth["vercel-ai-gateway"], {
    key: "vck_test_key",
    type: "api_key",
  });
  assert.deepEqual(auth["amazon-bedrock"], {
    env: { ["AWS_REGION"]: "eu-west-3" },
    type: "api_key",
  });
  assert.equal(auth.openrouter?.type, "oauth");
});

void test("accepts one credential for each provider in Pi's catalog", () => {
  const providers = Object.fromEntries(
    Array.from({ length: 41 }, (_, index) => [
      `provider-${String(index)}`,
      { key: "key", type: "api_key" },
    ]),
  );
  assert.equal(Object.keys(parseMaiaAuthFile(file(providers))).length, 41);
  assert.ok(MAX_MAIA_AUTH_PROVIDERS >= 41);
});

void test("refuses empty, multi-line and shapeless credentials", () => {
  [
    { key: "", type: "api_key" },
    { key: "first\nsecond", type: "api_key" },
    { env: { ["1BAD"]: "x" }, type: "api_key" },
    { access: "", expires: 1, refresh: "", type: "oauth" },
  ].forEach((credential) => {
    assert.throws(() => parseMaiaAuthFile(file({ provider: credential })));
  });
});
