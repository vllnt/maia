import { Predicate } from "effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { inputSchemaFor } from "../runtime-schema/effect-schema.js";

import * as boardEffectSchemas from "./effect-schema.js";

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

describe("board schemas hold no unbounded field", () => {
  const schemas = Object.entries(boardEffectSchemas).filter(([, value]) =>
    Schema.isSchema(value),
  );

  it("walks every exported board schema", () => {
    expect(schemas.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "boardEffectSchema",
        "boardThreadEffectSchema",
        "boardMessageEffectSchema",
        "boardActorEffectSchema",
        "boardPathEffectSchema",
        "boardTaskStateEffectSchema",
        "boardLimitsEffectSchema",
        "boardTaskEffectSchema",
        "boardTaskClaimParametersEffectSchema",
        "boardRequestEffectSchema",
        "boardResultEffectSchema",
        "boardThreadSummaryEffectSchema",
        "boardMessageReplyParametersEffectSchema",
        "boardPathReadResultEffectSchema",
        "boardThreadShowResultEffectSchema",
        "boardThreadRequestEffectSchema",
        "boardThreadResultEffectSchema",
        "boardTaskPlanParametersEffectSchema",
        "boardTaskPlanResultEffectSchema",
        "boardPlanRequestEffectSchema",
      ]),
    );
  });

  it("gives every string a maximum length and every array a maximum count", () => {
    const findings = schemas.flatMap(([name, schema]) =>
      unbounded(inputSchemaFor(schema as Schema.Top), name),
    );
    expect(findings).toEqual([]);
  });

  it("would report a string and an array that carry no bound", () => {
    expect(
      unbounded(
        inputSchemaFor(
          Schema.Struct({
            items: Schema.Array(Schema.String),
            name: Schema.String,
          }),
        ),
        "probe",
      ),
    ).toEqual([
      "probe.properties.items: array without maxItems",
      "probe.properties.items.items: string without maxLength",
      "probe.properties.name: string without maxLength",
    ]);
  });
});
