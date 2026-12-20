import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { storedRowDecoder } from "./row.js";

const decodeNote = storedRowDecoder(
  Schema.Struct({ id: Schema.String, text: Schema.String }),
  { key: "id", table: "notes" },
);

describe("stored row decoding", () => {
  it("returns a row that matches its schema", () => {
    expect(decodeNote({ id: "note_01", text: "kept" })).toEqual({
      id: "note_01",
      text: "kept",
    });
  });

  it("raises storage_corrupt naming the table and key, without the row's values", () => {
    let failure: unknown;
    try {
      decodeNote({ id: 7, text: "private words" });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      code: "storage_corrupt",
      message: "A stored row of notes (key id) is malformed.",
    });
    expect(String(failure)).not.toContain("private words");
  });
});
