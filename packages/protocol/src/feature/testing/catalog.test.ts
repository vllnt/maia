import * as Schema from "effect/Schema";
import { expect, test } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../registry.js";

import { catalogOperations, catalogSchemaOf, OPAQUE_KEY } from "./catalog.js";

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

test("lists each constraint the exporter cannot write by path and label", () => {
  const bounded = Schema.String.check(
    Schema.makeFilter((value: string) => value.length % 2 === 0, {
      expected: "an even length",
    }),
  );
  const schema = Schema.Struct({
    empty: Schema.declare((value): value is object => value !== null, {
      description: "a non-null value",
    }),
    tags: Schema.Array(bounded),
    text: bounded,
  });
  expect(catalogSchemaOf(schema)).toEqual({
    schema: expect.objectContaining({
      [OPAQUE_KEY]: [
        ".empty: a non-null value",
        ".tags[]: an even length",
        ".text: an even length",
      ],
    }),
  });
  expect(catalogSchemaOf(Schema.String.check(Schema.isMaxLength(8)))).toEqual({
    schema: { maxLength: 8, type: "string" },
  });
});

test("refuses a schema whose export points into definitions", () => {
  const named = Schema.String.annotate({ identifier: "Named" });
  expect(catalogSchemaOf(Schema.Struct({ name: named }))).toEqual({
    failure: "it holds a $ref, which the lock cannot compare",
  });
});
