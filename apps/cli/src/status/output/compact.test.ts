import assert from "node:assert/strict";
import test from "node:test";

import type { LocalNodeStatusResult } from "@maiaos/sdk";

import { NODE_STATUS } from "../testing/node-status.js";

import { projectStatusResult, sumObservationWarningTrees } from "./compact.js";

void test("aggregates observation warningTrees without inventing samples", () => {
  const observations: LocalNodeStatusResult["processResources"]["observations"] =
    {
      ...NODE_STATUS.processResources.observations,
      cpuTimeMilliseconds: {
        availableTrees: 2,
        budget: "declared_per_tree_limit",
        maximumValue: 1,
        state: "partial",
        unavailableTrees: 0,
        warningTrees: 1,
      },
      rssBytes: {
        availableTrees: 2,
        budget: "declared_per_tree_limit",
        maximumValue: 4,
        state: "partial",
        unavailableTrees: 0,
        warningTrees: 2,
      },
    };
  assert.equal(sumObservationWarningTrees(observations), 3);
  const omitted = {
    ...observations,
    ioReadBytes: {
      availableTrees: 0,
      budget: "unavailable_not_declared" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
    },
  };
  assert.equal(
    sumObservationWarningTrees(
      omitted as unknown as LocalNodeStatusResult["processResources"]["observations"],
    ),
    3,
  );
  const nodeWithWarnings: LocalNodeStatusResult = {
    ...NODE_STATUS,
    processResources: { ...NODE_STATUS.processResources, observations },
  };
  assert.equal(
    projectStatusResult(nodeWithWarnings).processResources.warningTrees,
    3,
  );
});
