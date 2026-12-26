import { readFileSync } from "node:fs";
import { join } from "node:path";

import { lockNamesOf } from "../../../scripts/quality/arch/catalog-shards/catalog-shards.mjs";

/**
 * Reads operation input schemas from the protocol catalog lock, so a
 * generated usage line follows the schema it documents.
 */

/** @typedef {Readonly<Record<string, unknown>>} JsonNode */

const CATALOG = "packages/protocol/catalog";
const SCHEMA_REFERENCE = "#/schemas/";

/** @param {unknown} value @returns {value is JsonNode} */
export const isNode = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A schema of operation `id` with every `$ref` replaced by its target. A
 * reference that is not `#/schemas/<key>`, names no schema, or leads back
 * to itself fails.
 * @param {{ readonly id: string, readonly node: unknown, readonly schemas: Readonly<Record<string, unknown>>, readonly seen: ReadonlySet<string> }} input
 * @returns {unknown}
 */
const expand = ({ id, node, schemas, seen }) => {
  if (Array.isArray(node))
    return node.map((each) => expand({ id, node: each, schemas, seen }));
  if (!isNode(node)) return node;
  const reference = node.$ref;
  if (reference === undefined)
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        expand({ id, node: value, schemas, seen }),
      ]),
    );
  const key =
    typeof reference === "string" && reference.startsWith(SCHEMA_REFERENCE)
      ? reference.slice(SCHEMA_REFERENCE.length)
      : "";
  if (!Object.hasOwn(schemas, key))
    throw new Error(`${id}: ${String(reference)} names no schema in the lock`);
  if (seen.has(key))
    throw new Error(`${id}: ${String(reference)} refers back to itself`);
  const next = new Set([...seen, key]);
  return expand({ id, node: schemas[key], schemas, seen: next });
};

/**
 * An operation's expanded input schema; it fails without an object of
 * properties.
 * @param {{ readonly id: string, readonly input: string, readonly schemas: Readonly<Record<string, unknown>> }} entry
 * @returns {JsonNode}
 */
const inputSchema = ({ id, input, schemas }) => {
  const node = { $ref: `${SCHEMA_REFERENCE}${input}` };
  const schema = expand({ id, node, schemas, seen: new Set() });
  if (!isNode(schema) || !isNode(schema.properties))
    throw new Error(`${id}: the input schema has no properties`);
  return schema;
};

/**
 * The expanded input schema of each named operation in the catalog lock.
 * An operation named twice, found in no shard or in two, or an input schema
 * without an object of properties, fails.
 * @param {string} root @param {ReadonlyArray<string>} operations
 * @returns {ReadonlyMap<string, JsonNode>}
 */
export const readCatalogInputs = (root, operations) => {
  const found = lockNamesOf(join(root, CATALOG)).flatMap((name) => {
    /** @type {{ operations: ReadonlyArray<{ id: string, input: string }>, schemas: Readonly<Record<string, unknown>> }} */
    const shard = JSON.parse(readFileSync(join(root, CATALOG, name), "utf8"));
    return shard.operations
      .filter(({ id }) => operations.includes(id))
      .map(
        ({ id, input }) =>
          /** @type {const} */ ([
            id,
            inputSchema({ id, input, schemas: shard.schemas }),
          ]),
      );
  });
  operations.forEach((operation) => {
    const counts = [operations, found.map(([id]) => id)].map(
      (ids) => ids.filter((id) => id === operation).length,
    );
    if (counts.join(",") !== "1,1")
      throw new Error(
        `${operation}: expected one setting and one catalog lock entry, found ${counts.join(" and ")}`,
      );
  });
  return new Map(found);
};
