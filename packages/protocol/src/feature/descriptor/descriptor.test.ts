import { describe, expect, it } from "vitest";

import { defineMaiaFeature } from "./descriptor.js";

describe("feature descriptor authoring", () => {
  it("returns the authored descriptor itself, adding no metadata", () => {
    const feature = {
      contributions: { routines: [], rules: [], schedules: [], skills: [] },
      id: "example",
      operations: [],
      schemaVersion: "maia.feature/example/v1",
    } as const;

    expect(defineMaiaFeature(feature)).toBe(feature);
  });
});
