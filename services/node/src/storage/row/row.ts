import { Option, Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** Where a decoded row lives: its table and the names of its key columns. */
export type StoredRowSource = { readonly key: string; readonly table: string };

/**
 * Decodes rows read from SQLite with one schema. A row of the wrong shape is
 * corrupt storage: it raises `storage_corrupt` naming the table and its key
 * columns, never a value of the wrong type (docs/contributing/effect.mdx, SQL
 * row assertion). The message carries no row value, since a stored row can
 * hold user data.
 */
export const storedRowDecoder = <TSchema extends Schema.Decoder<unknown>>(
  schema: TSchema,
  { key, table }: StoredRowSource,
) => {
  const decode = Schema.decodeUnknownOption(schema);
  return (row: unknown): TSchema["Type"] =>
    Option.getOrThrowWith(decode(row), () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        `A stored row of ${table} (key ${key}) is malformed.`,
      ),
    );
};
