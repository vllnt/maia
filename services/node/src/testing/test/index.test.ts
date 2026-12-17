import { expect, it } from "vitest";

import { isPlanted, sentinelPlanted, sentinelRuns } from "./index.js";

it(sentinelRuns, () => {
  expect(import.meta.url).toMatch(/\/test\/index\.test\.ts$/u);
});

it.runIf(isPlanted())(sentinelPlanted, () => {
  expect(isPlanted()).toBe(false);
});
