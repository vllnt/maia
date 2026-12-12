import * as Schema from "effect/Schema";
import { expect, test } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../registry.js";

import {
  catalogOperations,
  catalogSchemaOf,
  OPAQUE_KEY,
  outputOf,
} from "./catalog.js";

test("exports the input, output and error JSON Schema of every registry operation", () => {
  const operations = catalogOperations();
  expect(operations.map(({ id }) => id)).toEqual(
    MAIA_FEATURE_OPERATIONS.map(({ method }) => method),
  );
  expect(
    operations.flatMap(({ error, id, input, output }) =>
      Object.entries({ error, input, output }).flatMap(([role, schema]) =>
        "failure" in schema ? [`${id} ${role}: ${schema.failure}`] : [],
      ),
    ),
  ).toEqual([]);
});

test("lists each constraint the exporter cannot write on the node it constrains", () => {
  const bounded = Schema.String.check(
    Schema.makeFilter((value: string) => value.length % 2 === 0, {
      expected: "an even length",
    }),
  );
  const labels = { [OPAQUE_KEY]: ["an even length"] };
  const schema = Schema.Struct({
    "a.b": bounded,
    choice: Schema.Union([bounded, Schema.Array(bounded)]),
    empty: Schema.declare((value): value is object => value !== null, {
      description: "a non-null value",
    }),
    pair: Schema.Tuple([Schema.String, bounded]),
    tags: Schema.Array(bounded),
    "x/y": Schema.optional(bounded),
  });
  expect(catalogSchemaOf(schema)).toMatchObject({
    schema: {
      properties: {
        "a.b": labels,
        choice: { anyOf: [labels, { items: labels }] },
        empty: { [OPAQUE_KEY]: ["a non-null value"] },
        pair: { items: [{ type: "string" }, labels] },
        tags: { items: labels },
        "x/y": { anyOf: [labels, { type: "null" }] },
      },
    },
  });
  expect(catalogSchemaOf(Schema.String.check(Schema.isMaxLength(8)))).toEqual({
    schema: { maxLength: 8, type: "string" },
  });
});

const labeled = (label: string) =>
  Schema.String.check(
    Schema.makeFilter((value: string) => value !== label, { expected: label }),
  );
const labelsOf = (...labels: readonly string[]) => ({
  [OPAQUE_KEY]: labels,
});

test("places labels on the member they constrain when unions flatten", () => {
  const variant = (kind: string) =>
    Schema.Struct({ kind: Schema.Literal(kind), value: labeled(kind) });
  const schema = Schema.Struct({
    expanded: Schema.Union([Schema.Number, labeled("expanded")]),
    nested: Schema.Union([
      Schema.Union([variant("a"), variant("b")]),
      variant("c"),
    ]),
    nullable: Schema.Union([Schema.NullOr(Schema.String), labeled("nullable")]),
  });
  const value = (kind: string) => ({ properties: { value: labelsOf(kind) } });
  expect(catalogSchemaOf(schema)).toMatchObject({
    schema: {
      properties: {
        expanded: {
          anyOf: [{ type: "number" }, { type: "string" }, labelsOf("expanded")],
        },
        nested: { anyOf: [value("a"), value("b"), value("c")] },
        nullable: {
          anyOf: [{ type: "string" }, { type: "null" }, labelsOf("nullable")],
        },
      },
    },
  });
  expect(JSON.stringify(catalogSchemaOf(schema))).not.toContain('"/');
});

test("places a label on the keys of a record as well as its values", () => {
  const schema = Schema.Record(labeled("key"), labeled("value"));
  expect(catalogSchemaOf(Schema.Struct({ headers: schema }))).toMatchObject({
    schema: {
      properties: {
        headers: {
          additionalProperties: labelsOf("value"),
          propertyNames: labelsOf("key"),
        },
      },
    },
  });
});

test("keeps a null branch, so a nullable field differs from a required one", () => {
  const nullable = catalogSchemaOf(
    Schema.Struct({ budget: Schema.NullOr(Schema.Number) }),
  );
  expect(JSON.stringify(nullable)).toContain('{"type":"null"}');
  expect(nullable).not.toEqual(
    catalogSchemaOf(Schema.Struct({ budget: Schema.Number })),
  );
});

test("refuses an alias once a success result names the aliased method", () => {
  const result = Schema.Struct({
    method: Schema.Literal("voice.managed-turn.confirm"),
  });
  expect(
    outputOf("voice.managed-turn.confirm", [
      ["voice.managed-turn.confirm", result.ast],
      ["turn.send", result.ast],
    ]),
  ).toEqual({
    failure: "a success result names the method, so its alias is stale",
  });
});

test("refuses a schema whose export points into definitions", () => {
  const named = Schema.String.annotate({ identifier: "Named" });
  expect(catalogSchemaOf(Schema.Struct({ name: named }))).toEqual({
    failure: "it holds a $ref, which the lock cannot compare",
  });
});
