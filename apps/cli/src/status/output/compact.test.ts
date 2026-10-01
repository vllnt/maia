import assert from "node:assert/strict";
import test from "node:test";

import type { LocalNodeStatusResult } from "@maiaos/sdk";

import { sumObservationWarningTrees } from "./compact.js";

const metric = (warningTrees: number) =>
  ({
    availableTrees: 1,
    budget: "declared_per_tree_limit",
    state: "partial",
    unavailableTrees: 0,
    warningTrees,
  }) as const;

void test("status warning trees sum every observed metric and ignore the tree count", () => {
  const observations: LocalNodeStatusResult["processResources"]["observations"] =
    {
      cpuTimeMilliseconds: metric(1),
      fileDescriptorCount: metric(0),
      ioReadBytes: metric(2),
      ioWriteBytes: metric(0),
      observedPeakRssBytes: metric(0),
      processCount: metric(0),
      rssBytes: metric(4),
      treeCount: 9,
    };
  assert.equal(sumObservationWarningTrees(observations), 7);
});
