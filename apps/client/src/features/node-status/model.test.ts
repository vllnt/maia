import assert from "node:assert/strict";
import test from "node:test";

import type { NodeStatusSnapshot } from "@maiaos/client-core/node-status";

import { nodeStatusIndicatorModel } from "./model.ts";

const snapshot = {
  lifecycle: "ready",
  processResources: { pressure: "healthy" },
  profile: "default",
} as NodeStatusSnapshot;

void test("node status calls only a reported healthy ready snapshot running", () => {
  assert.deepEqual(nodeStatusIndicatorModel({ snapshot, state: "ready" }), {
    detail: "Profile default",
    label: "Running",
    positive: true,
  });
  assert.deepEqual(
    nodeStatusIndicatorModel({
      snapshot: {
        ...snapshot,
        processResources: {
          ...snapshot.processResources,
          pressure: "observed_pressure",
        },
      },
      state: "ready",
    }),
    { detail: "Profile default", label: "Observed pressure", positive: false },
  );
});

void test("node status fallback remains explicitly unreachable", () => {
  assert.equal(
    nodeStatusIndicatorModel({ state: "unavailable" }).label,
    "Not reachable",
  );
  assert.equal(
    nodeStatusIndicatorModel({ state: "checking" }).label,
    "Checking…",
  );
});
