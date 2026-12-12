/**
 * The json-render catalog of the protocol's UI spec catalog. Each
 * component's props start as an Effect Schema read from `UI_SPEC_CATALOG`;
 * Effect writes its JSON Schema and Zod reads that back as the schema
 * json-render validates with. Zod and json-render stay in this folder.
 */

import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react";
import { UI_SPEC_CATALOG } from "@maiaos/protocol";
import * as Schema from "effect/Schema";
import { z } from "zod";

const { components } = UI_SPEC_CATALOG;

/** A component the catalog names. */
export type ComponentName = keyof typeof components;

/**
 * The Effect Schema of a component's props, as the protocol decodes them:
 * each prop takes one of its listed values, and a component without props
 * takes an empty object.
 */
export const propsSchemaOf = (
  props: Readonly<Record<string, readonly string[]>>,
): Schema.Top => {
  const fields = Object.entries(props);
  return fields.length === 0
    ? Schema.Record(Schema.String, Schema.Never)
    : Schema.Struct(
        Object.fromEntries(
          fields.map(([name, values]) => [name, Schema.Literals(values)]),
        ),
      );
};

/** The Zod schema of an Effect Schema, read from its JSON Schema. */
export const zodOf = (effect: Schema.Top): z.ZodType =>
  z.fromJSONSchema(
    Schema.toJsonSchemaDocument(effect, { onExcessProperty: "error" }).schema,
  );

const propsOf = (name: ComponentName): z.ZodType =>
  zodOf(propsSchemaOf(components[name].props));

/** The web catalog: every protocol component with its generated props schema. */
export const catalog = defineCatalog(schema, {
  actions: {},
  components: {
    ["TaskBoard"]: {
      description: "The Tasks board: its lanes, in order.",
      props: propsOf("TaskBoard"),
      slots: ["default"],
    },
    ["TaskLane"]: {
      description: "One lane of the Tasks board.",
      props: propsOf("TaskLane"),
      slots: [],
    },
  },
});
