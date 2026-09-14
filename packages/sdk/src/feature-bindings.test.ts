import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";

import {
  SDK_FEATURE_BINDINGS,
  SDK_FEATURE_BINDINGS_ARE_EXHAUSTIVE,
  SDK_FEATURE_BINDINGS_ARE_VALID,
} from "./feature-bindings.js";

void test("SDK feature bindings exactly project the protocol registry", () => {
  assert.equal(SDK_FEATURE_BINDINGS_ARE_VALID, true);
  assert.equal(SDK_FEATURE_BINDINGS_ARE_EXHAUSTIVE, true);
  assert.deepEqual(
    SDK_FEATURE_BINDINGS,
    MAIA_FEATURE_OPERATIONS.map(({ method, sdk }) => ({ method, ...sdk })),
  );
  assert.equal(
    new Set(SDK_FEATURE_BINDINGS.map(({ method }) => method)).size,
    SDK_FEATURE_BINDINGS.length,
  );
});
