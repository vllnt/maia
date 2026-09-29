import { describe, expect, it } from "vitest";

import {
  capabilityDescriptorSchema,
  capabilityListSchema,
  capabilityNameSchema,
} from "./capability.js";

const capabilities = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    name: `capability.item${String(index)}`,
    version: 1,
  }));

describe("capability descriptors", () => {
  it("accepts lowercase dotted, dashed and underscored capability names", () => {
    ["runtime", "runtime.probe", "voice-pi.relay_v2", "a".repeat(128)].forEach(
      (name) => {
        expect(capabilityNameSchema.parse(name)).toBe(name);
      },
    );
  });

  it("rejects malformed or oversized capability names", () => {
    [
      "",
      "Runtime",
      "1runtime",
      "runtime.",
      "runtime..probe",
      "runtime probe",
      "a".repeat(129),
    ].forEach((name) => {
      expect(capabilityNameSchema.safeParse(name).success).toBe(false);
    });
  });

  it("bounds descriptor versions to positive 16-bit integers", () => {
    expect(
      capabilityDescriptorSchema.parse({ name: "runtime.probe", version: 1 }),
    ).toEqual({ name: "runtime.probe", version: 1 });
    expect(
      capabilityDescriptorSchema.parse({
        name: "runtime.probe",
        version: 65_535,
      }).version,
    ).toBe(65_535);
    [0, -1, 1.5, 65_536, "1"].forEach((version) => {
      expect(
        capabilityDescriptorSchema.safeParse({
          name: "runtime.probe",
          version,
        }).success,
      ).toBe(false);
    });
    expect(
      capabilityDescriptorSchema.safeParse({
        extra: true,
        name: "runtime.probe",
        version: 1,
      }).success,
    ).toBe(false);
  });

  it("caps capability lists at 256 uniquely named entries", () => {
    expect(capabilityListSchema.parse([])).toEqual([]);
    expect(capabilityListSchema.parse(capabilities(256))).toHaveLength(256);
    expect(capabilityListSchema.safeParse(capabilities(257)).success).toBe(
      false,
    );
  });
});
