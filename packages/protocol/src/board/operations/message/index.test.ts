import { describe, expect, it } from "vitest";

import { BOARD_FEATURE } from "../../index.js";

import * as operations from "./index.js";

describe("board message operations", () => {
  it("name each descriptor after its method and keep it in the board feature", () => {
    const entries = Object.entries(operations);
    expect(entries.length).toBeGreaterThan(0);
    entries.forEach(([name, operation]) => {
      expect(name).toBe(
        `${operation.method.replaceAll(/[.-]/gu, "_").toUpperCase()}_OPERATION`,
      );
      expect(BOARD_FEATURE.operations).toContain(operation);
    });
  });
});
