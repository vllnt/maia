import assert from "node:assert/strict";
import test from "node:test";

import type { NodeStatusSnapshot } from "@maiaos/client-core/node-status";

import { nodeStatusIndicatorModel } from "./node-status-model.ts";

const snapshot = {
  lifecycle: "ready",
  processResources: { pressure: "healthy" },
  profile: "default",
} as NodeStatusSnapshot;

void test("node status labels only a reported healthy ready snapshot as ready", () => {
  assert.deepEqual(nodeStatusIndicatorModel({ snapshot, state: "ready" }), {
    detail: "Profile default; lifecycle ready; process pressure healthy.",
    label: "Node ready",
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
    {
      detail:
        "Profile default; lifecycle ready; process pressure observed pressure.",
      label: "Node observed pressure",
      positive: false,
    },
  );
});

void test("node status fallback remains explicitly unavailable", () => {
  assert.equal(
    nodeStatusIndicatorModel({ state: "unavailable" }).label,
    "Node unavailable",
  );
});
