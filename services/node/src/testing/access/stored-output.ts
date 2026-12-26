import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/**
 * The ways a stored copy of `marker` could look: the raw bytes, lower and
 * upper hex, its SHA-256 digest, and base64 at each of the three byte
 * alignments it can start at inside a longer encoded value.
 */
export const storedOutputForms = (marker: Uint8Array): readonly Buffer[] => {
  const bytes = Buffer.from(marker);
  const hex = bytes.toString("hex");
  const base64 = [0, 1, 2].map((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString(
      "base64",
    );
    const end = Math.floor((offset + bytes.byteLength) / 3) * 4;
    return encoded.slice(offset === 0 ? 0 : 4, end);
  });
  return [
    bytes,
    ...[
      hex,
      hex.toUpperCase(),
      createHash("sha256").update(bytes).digest("hex"),
      ...base64,
    ].map((form) => Buffer.from(form, "utf8")),
  ];
};

const holdsForm = (value: unknown, forms: readonly Buffer[]): boolean => {
  if (typeof value === "string") {
    const text = Buffer.from(value, "utf8");
    return forms.some((form) => text.includes(form));
  }
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value);
    return forms.some((form) => bytes.includes(form));
  }
  return false;
};

/** Every `table.column` of every table whose stored value holds a form of `marker`. */
export const tablesHoldingOutput = (
  database: DatabaseSync,
  marker: Uint8Array,
): readonly string[] => {
  const forms = storedOutputForms(marker);
  const tables = database
    .prepare(
      `SELECT name FROM sqlite_schema
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));
  return tables.flatMap((table) =>
    database
      .prepare(`SELECT * FROM "${table}"`)
      .all()
      .flatMap((row) =>
        Object.entries(row)
          .filter(([, value]) => holdsForm(value, forms))
          .map(([column]) => `${table}.${column}`),
      ),
  );
};

/** Whether the database file or its WAL holds a form of `marker` anywhere, free pages included. */
export const databaseFilesHoldOutput = (
  databasePath: string,
  marker: Uint8Array,
): boolean => {
  const forms = storedOutputForms(marker);
  return [databasePath, `${databasePath}-wal`]
    .filter((path) => existsSync(path))
    .some((path) => holdsForm(readFileSync(path), forms));
};
