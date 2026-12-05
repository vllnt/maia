import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";

import { createLocalNodeClient } from "../client/index.js";

/**
 * The built Local Node client. Its transport is never reached: the check reads
 * the client's methods and calls none.
 */
const client = createLocalNodeClient({
  request: () => Promise.reject(new Error("No request is sent.")),
});

void test("every registry binding to the Local Node client names a method the built client has", () => {
  const missing = MAIA_FEATURE_OPERATIONS.flatMap(({ method, sdk }) =>
    sdk === false ||
    sdk.client !== "local-node" ||
    typeof Reflect.get(client, sdk.operation) === "function"
      ? []
      : [`${method} -> ${sdk.operation}`],
  );
  assert.deepEqual(missing, []);
});
