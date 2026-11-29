import assert from "node:assert/strict";
import test from "node:test";

import { WEBHOOK_SECRET_ENV_PREFIX } from "@maiaos/sdk";

import { WEBHOOKS_TREE } from "./tree.js";

void test("the add usage names the prefix of a webhook's signing variable (WEBHOOK-SECRETENV)", () => {
  const usages = WEBHOOKS_TREE.leaves.map((row) => row[0]);
  assert.deepEqual(
    usages.filter((usage) => usage.includes("--secret-env")),
    usages.filter((usage) =>
      usage.includes(`--secret-env <${WEBHOOK_SECRET_ENV_PREFIX}NAME> `),
    ),
  );
  assert.equal(
    usages.filter((usage) => usage.includes("--secret-env")).length,
    1,
  );
});
