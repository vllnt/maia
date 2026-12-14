import { describe, expect, it } from "vitest";

import { GOAL_FEATURE } from "../index.js";

import * as operations from "./index.js";

describe("goal operations", () => {
  it("name each descriptor after its method and keep it in the goal feature", () => {
    const entries = Object.entries(operations);
    expect(entries.length).toBeGreaterThan(0);
    entries.forEach(([name, operation]) => {
      expect(name).toBe(
        `${operation.method.replaceAll(/[.-]/gu, "_").toUpperCase()}_OPERATION`,
      );
      expect(GOAL_FEATURE.operations).toContain(operation);
    });
  });
});
