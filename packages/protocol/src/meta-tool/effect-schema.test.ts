import { Predicate } from "effect";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { inputSchemaFor } from "../runtime-schema/effect-schema.js";

import {
  metaToolAskInputSchema,
  metaToolSearchInputSchema,
} from "./contract.js";
import {
  metaToolAskInputEffectSchema,
  metaToolSearchInputEffectSchema,
} from "./effect-schema.js";

const nodeAccepts = (
  node: object,
  key: string,
  test: (value: unknown) => boolean,
) => !Predicate.hasProperty(node, key) || test(node[key]);

/**
 * How Ajv 6, the validator MCP clients ship, reads a draft-07 string node:
 * it compiles `pattern` with `new RegExp` and no flag, counts lengths in
 * code points and checks each nested branch.
 */
const clientAccepts = (node: unknown, value: string): boolean => {
  if (!Predicate.isObject(node)) return true;
  const length = Array.from(value, () => 1).length;
  return [
    nodeAccepts(
      node,
      "pattern",
      (pattern) =>
        typeof pattern === "string" && new RegExp(pattern).test(value),
    ),
    nodeAccepts(
      node,
      "minLength",
      (minimum) => typeof minimum === "number" && length >= minimum,
    ),
    nodeAccepts(
      node,
      "maxLength",
      (maximum) => typeof maximum === "number" && length <= maximum,
    ),
    nodeAccepts(
      node,
      "allOf",
      (branches) =>
        Array.isArray(branches) &&
        branches.every((branch) => clientAccepts(branch, value)),
    ),
  ].every(Boolean);
};

const emittedField = (schema: Schema.Top, key: string): unknown => {
  const { properties } = inputSchemaFor(schema);
  return Predicate.isObject(properties) &&
    Predicate.hasProperty(properties, key)
    ? properties[key]
    : undefined;
};

const laptop = "\u{1F4BB}";
const script = "\u{1D4B3}";
const controls = [
  "\n",
  "\t",
  "\u0000",
  "\u001F",
  "\u007F",
  "\u0085",
  "\u009F",
  "\u2028",
  "\u2029",
];
const invalid = controls.map((control) => `a${control}b`);

/** Plain words, then each control or separator, then the empty string. */
const lines = (maximum: number) => [
  "create session",
  `${laptop.repeat(maximum - 1)}${script}`,
  laptop.repeat(maximum + 1),
  "",
  ...invalid,
];

const expected = [true, true, false, false, ...invalid.map(() => false)];

const fields = [
  {
    key: "query",
    maximum: 200,
    parser: metaToolSearchInputSchema,
    schema: metaToolSearchInputEffectSchema,
    wrap: (value: string) => ({ query: value }),
  },
  {
    key: "reason",
    maximum: 1024,
    parser: metaToolAskInputSchema,
    schema: metaToolAskInputEffectSchema,
    wrap: (value: string) => ({
      commandId: "cmd_01",
      input: {},
      operation: "session.create",
      reason: value,
    }),
  },
] as const;

describe("meta-tool text", () => {
  it.each(fields)("emits $key so a JSON Schema client agrees", (field) => {
    const node = emittedField(field.schema, field.key);
    expect(node).toMatchObject({ pattern: expect.any(String) });
    expect(JSON.stringify(node)).toContain(
      `"maxLength":${String(field.maximum)}`,
    );
    expect(
      lines(field.maximum).map((value) => clientAccepts(node, value)),
    ).toEqual(expected);
  });

  it.each(fields)("parses $key in code points on one line", (field) => {
    expect(
      lines(field.maximum).map(
        (value) => field.parser.safeParse(field.wrap(value)).success,
      ),
    ).toEqual(expected);
  });
});
