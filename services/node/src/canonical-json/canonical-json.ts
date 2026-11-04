import { createHash } from "node:crypto";

import { Schema } from "effect";

export const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** Keys in code-unit order at every depth, so equal values have one byte form. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested !== "object" || nested === null || Array.isArray(nested)
      ? nested
      : Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) =>
            left < right ? -1 : Number(left > right),
          ),
        ),
  );

/** Stored JSON text as an object; malformed text throws and the store fails closed. */
export const decodeJsonObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
