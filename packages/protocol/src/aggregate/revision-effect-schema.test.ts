import { describe, expect, it } from "vitest";

import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import { aggregateRevisionEffectSchema } from "./revision-effect-schema.js";

const revisionSchema = makeEffectRuntimeSchema(aggregateRevisionEffectSchema);

describe("aggregate revision schema", () => {
  it("accepts canonical non-negative signed 64-bit decimal revisions", () => {
    ["0", "1", "42", "9223372036854775807"].forEach((revision) => {
      expect(revisionSchema.parse(revision)).toBe(revision);
    });
  });

  it("rejects values beyond the signed 64-bit maximum", () => {
    expect(revisionSchema.safeParse("9223372036854775808").success).toBe(false);
    expect(revisionSchema.safeParse("9999999999999999999").success).toBe(false);
    expect(revisionSchema.safeParse("10000000000000000000").success).toBe(
      false,
    );
  });

  it("rejects non-canonical, signed, fractional and non-string revisions", () => {
    ["", "00", "01", "-1", "+1", "1.0", "1e3", " 1", "1 ", "0x1"].forEach(
      (revision) => {
        expect(revisionSchema.safeParse(revision).success).toBe(false);
      },
    );
    [0, 1, 1n, true, undefined].forEach((revision) => {
      expect(revisionSchema.safeParse(revision).success).toBe(false);
    });
  });
});
