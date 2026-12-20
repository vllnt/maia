import { describe, expect, it } from "vitest";

import { TERMINAL_FEATURE } from "../../index.js";

import * as operations from "./index.js";

describe("terminal controller operations", () => {
  it("name each descriptor after its method and keep it in the terminal feature", () => {
    const entries = Object.entries(operations);
    expect(entries.length).toBeGreaterThan(0);
    entries.forEach(([name, operation]) => {
      expect(name).toBe(
        `${operation.method.replaceAll(/[.-]/gu, "_").toUpperCase()}_OPERATION`,
      );
      expect(TERMINAL_FEATURE.operations).toContain(operation);
    });
  });
});
