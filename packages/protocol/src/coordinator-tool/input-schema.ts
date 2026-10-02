import { Predicate } from "effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";

import { localNodeRequestPayloadEffectSchema } from "../local-node/effect-schema.js";

const collectParameters = (
  schema: unknown,
  found: Map<string, Schema.Top>,
): void => {
  if (
    Predicate.hasProperty(schema, "members") &&
    Array.isArray(schema.members)
  ) {
    schema.members.forEach((member: unknown) => {
      collectParameters(member, found);
    });
    return;
  }
  if (!Predicate.hasProperty(schema, "fields")) return;
  const fields: unknown = schema.fields;
  if (
    Predicate.hasProperty(fields, "method") &&
    Predicate.hasProperty(fields.method, "literal") &&
    Predicate.isString(fields.method.literal) &&
    Predicate.hasProperty(fields, "parameters") &&
    Schema.isSchema(fields.parameters)
  )
    found.set(fields.method.literal, fields.parameters);
};

/** Each request's parameters, read from the protocol's own request union. */
export const requestParametersEffectSchemas = (): ReadonlyMap<
  string,
  Schema.Top
> => {
  const found = new Map<string, Schema.Top>();
  collectParameters(localNodeRequestPayloadEffectSchema, found);
  return found;
};

const isNullBranch = (branch: unknown): boolean =>
  Predicate.hasProperty(branch, "type") && branch.type === "null";

/**
 * An optional protocol field is absent or valid, never `null`; the generated
 * `anyOf [schema, null]` would invite a value the Node rejects.
 */
export const withoutNullBranches = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(withoutNullBranches);
  if (!Predicate.isObject(node)) return node;
  const cleaned = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      withoutNullBranches(value),
    ]),
  );
  const branches: unknown = cleaned.anyOf;
  if (!Array.isArray(branches)) return cleaned;
  const kept = branches.filter((branch) => !isNullBranch(branch));
  if (kept.length === branches.length) return cleaned;
  const { anyOf: _nullable, ...rest } = cleaned;
  const [only] = kept;
  if (kept.length === 1 && Predicate.isObject(only))
    return { ...rest, ...only };
  return { ...rest, anyOf: kept };
};

/** The draft-07 JSON Schema an MCP client validates tool arguments against. */
export const inputSchemaFor = (
  parameters: Schema.Top,
): Readonly<Record<string, unknown>> => {
  const document = JsonSchema.toDocumentDraft07(
    Schema.toJsonSchemaDocument(parameters, { onExcessProperty: "error" }),
  );
  const schema = withoutNullBranches({
    ...document.schema,
    ...(Object.keys(document.definitions).length === 0
      ? {}
      : { definitions: document.definitions }),
  });
  return Predicate.isObject(schema) ? { ...schema } : { type: "object" };
};
