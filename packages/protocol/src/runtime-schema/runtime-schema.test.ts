import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { createRuntimeSchema } from "./runtime-schema.js";
import { makeEffectRuntimeSchema } from "./runtime-schema-effect.js";

describe("runtime schema facade", () => {
  it("turns a throwing parser into parse and non-throwing safeParse", () => {
    const failure = new Error("expected a positive number");
    const positive = createRuntimeSchema((input: unknown) => {
      if (typeof input !== "number" || input <= 0) throw failure;
      return input;
    });

    expect(positive.parse(2)).toBe(2);
    expect(positive.safeParse(2)).toEqual({ data: 2, success: true });
    expect(() => positive.parse(-1)).toThrow(failure);
    expect(positive.safeParse(-1)).toEqual({ error: failure, success: false });
  });
});

describe("Effect runtime schema adapter", () => {
  const pointSchema = makeEffectRuntimeSchema(
    Schema.Struct({ x: Schema.Number, y: Schema.Number }),
  );

  it("decodes valid input through parse and safeParse", () => {
    expect(pointSchema.parse({ x: 1, y: 2 })).toEqual({ x: 1, y: 2 });
    expect(pointSchema.safeParse({ x: 1, y: 2 })).toEqual({
      data: { x: 1, y: 2 },
      success: true,
    });
  });

  it("rejects excess properties instead of stripping them", () => {
    expect(() => pointSchema.parse({ x: 1, y: 2, z: 3 })).toThrow();
    expect(pointSchema.safeParse({ x: 1, y: 2, z: 3 }).success).toBe(false);
  });

  it("reports every failing property and omits the rejected input", () => {
    const result = pointSchema.safeParse({ x: "one", y: "secret-value" });

    expect(result.success).toBe(false);
    if (!result.success) {
      const message = String(result.error);
      expect(message).toMatch(/\["x"\]/u);
      expect(message).toMatch(/\["y"\]/u);
      expect(message).not.toMatch(/secret-value/u);
    }
  });
});
