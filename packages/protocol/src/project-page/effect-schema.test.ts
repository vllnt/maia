import { Predicate } from "effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { inputSchemaFor } from "../runtime-schema/effect-schema.js";

import * as pageEffectSchemas from "./effect-schema.js";

/** Every string and array in a generated JSON Schema, with the keywords that bound it. */
const unbounded = (node: unknown, path: string): readonly string[] => {
  if (Array.isArray(node))
    return node.flatMap((item, index) =>
      unbounded(item, `${path}[${String(index)}]`),
    );
  if (!Predicate.isObject(node)) return [];
  const here: readonly string[] = [
    ...(node.type === "string" &&
    node.maxLength === undefined &&
    node.enum === undefined &&
    node.const === undefined
      ? [`${path}: string without maxLength`]
      : []),
    ...(node.type === "array" && node.maxItems === undefined
      ? [`${path}: array without maxItems`]
      : []),
  ];
  return [
    ...here,
    ...Object.entries(node).flatMap(([key, value]) =>
      unbounded(value, `${path}.${key}`),
    ),
  ];
};

describe("project page schemas hold no unbounded field", () => {
  const schemas = Object.entries(pageEffectSchemas).filter(([, value]) =>
    Schema.isSchema(value),
  );

  it("walks every exported Page schema", () => {
    expect(schemas.length).toBe(Object.keys(pageEffectSchemas).length);
    expect(schemas.length).toBeGreaterThan(25);
  });

  it("gives every string a maximum length and every array a maximum count", () => {
    // A bound read's result is that read's own schema, which its module bounds.
    const findings = schemas
      .flatMap(([name, schema]) =>
        unbounded(inputSchemaFor(schema as Schema.Top), name),
      )
      .filter((finding) => !finding.includes(".live.additionalProperties."));
    expect(findings).toEqual([]);
  });
});
