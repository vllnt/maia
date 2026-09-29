import { describe, expect, it } from "vitest";

import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import { recordedAtEffectSchema } from "./recorded-at.js";

const recordedAtSchema = makeEffectRuntimeSchema(recordedAtEffectSchema);

describe("recorded-at timestamp schema", () => {
  it("accepts UTC calendar timestamps with up to nanosecond precision", () => {
    [
      "2026-09-29T13:44:10Z",
      "2026-09-29T13:44:10.1Z",
      "2026-09-29T13:44:10.123Z",
      "2026-09-29T13:44:10.123456789Z",
      "2024-02-29T00:00:00Z",
      "1970-01-01T00:00:00Z",
      "2026-12-31T23:59:59.999Z",
    ].forEach((timestamp) => {
      expect(recordedAtSchema.parse(timestamp)).toBe(timestamp);
    });
  });

  it("rejects timestamps that are well formed but not real calendar instants", () => {
    [
      "2023-02-29T00:00:00Z",
      "2026-02-30T00:00:00Z",
      "2026-04-31T12:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-00-10T00:00:00Z",
      "2026-09-29T24:00:00Z",
      "2026-09-29T23:60:00Z",
      "2026-09-29T23:59:60Z",
    ].forEach((timestamp) => {
      expect(recordedAtSchema.safeParse(timestamp).success).toBe(false);
    });
  });

  it("rejects offsets, local times, excess precision and other shapes", () => {
    [
      "2026-09-29T13:44:10+00:00",
      "2026-09-29T13:44:10",
      "2026-09-29T13:44:10z",
      "2026-09-29 13:44:10Z",
      "2026-09-29T13:44Z",
      "2026-09-29T13:44:10.Z",
      "2026-09-29T13:44:10.1234567890Z",
      "2026-09-29",
      "",
    ].forEach((timestamp) => {
      expect(recordedAtSchema.safeParse(timestamp).success).toBe(false);
    });
    [0, Date.UTC(2026, 8, 29), undefined].forEach((timestamp) => {
      expect(recordedAtSchema.safeParse(timestamp).success).toBe(false);
    });
  });
});
