import { describe, expect, it } from "vitest";

import { unavailable } from "./readings.js";

describe("unavailable", () => {
  it("records why a listing could not be read", () => {
    expect(unavailable("timeout")).toEqual({
      reason: "timeout",
      status: "unavailable",
    });
    expect(unavailable("output_too_large")).toEqual({
      reason: "output_too_large",
      status: "unavailable",
    });
  });
});
