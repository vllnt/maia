import assert from "node:assert/strict";
import test from "node:test";

import {
  measured,
  twoTreeStatus,
  unmeasured,
} from "../../testing/node-status.js";

import { projectStatusResult, sumObservationWarningTrees } from "./compact.js";

void test("aggregates observation warningTrees without inventing samples", () => {
  const node = twoTreeStatus(
    {
      cpuTimeMilliseconds: measured(1, 1),
      observedPeakRssBytes: measured(4, 2),
    },
    { nextStep: "inspect_observed_pressure", pressure: "observed_pressure" },
  );
  const { observations } = node.processResources;
  assert.equal(sumObservationWarningTrees(observations), 3);
  const unsampled = {
    ...observations,
    ioReadBytes: unmeasured("unavailable_not_declared"),
  };
  assert.equal(sumObservationWarningTrees(unsampled), 3);
  assert.equal(projectStatusResult(node).processResources.warningTrees, 3);
});
