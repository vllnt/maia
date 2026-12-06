import { Predicate } from "effect";
import * as Schema from "effect/Schema";

import { localNodeRequestPayloadEffectSchema } from "../local-node/effect-schema.js";
import {
  projectPageCreateToolInputEffectSchema,
  projectPagePatchToolInputEffectSchema,
} from "../project-page/effect-schema.js";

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

/**
 * Smaller inputs a Session tool lists in place of its request's, where the
 * request's would cost every tool list kilobytes. Each admits every valid
 * request; the Node still checks each call against the request schema.
 */
export const sessionToolInputEffectSchemas: ReadonlyMap<string, Schema.Top> =
  new Map<string, Schema.Top>([
    ["project.page.create", projectPageCreateToolInputEffectSchema],
    ["project.page.patch", projectPagePatchToolInputEffectSchema],
  ]);
