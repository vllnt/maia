import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-20T10:00:00.000Z";
const digest = "a".repeat(64);

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

type Row = {
  readonly byteLength?: number;
  readonly content?: Uint8Array;
  readonly mediaType?: string;
  readonly name?: string;
  readonly ordinal?: number;
  readonly sha256?: string;
};

const insert = (database: DatabaseSync, row: Row = {}) =>
  database
    .prepare(
      `INSERT INTO session_turn_attachments(turn_id, ordinal, session_id, name,
         media_type, byte_length, sha256, content)
       VALUES ('turn_1', ?, 'session_1', ?, ?, ?, ?, ?)`,
    )
    .run(
      row.ordinal ?? 0,
      row.name ?? "diagram.png",
      row.mediaType ?? "image/png",
      row.byteLength ?? 3,
      row.sha256 ?? digest,
      row.content ?? new Uint8Array([1, 2, 3]),
    );

describe("migration 92", () => {
  it("adds the attachment table and its Session index", () => {
    const before = openAt(91);
    expect(() =>
      before.prepare("SELECT 1 FROM session_turn_attachments").get(),
    ).toThrow(/no such table/);
    const after = openAt(92);
    expect(
      after.prepare("SELECT count(*) AS n FROM session_turn_attachments").get(),
    ).toEqual({ n: 0 });
    expect(
      after
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session_turn_attachments' AND name NOT LIKE 'sqlite_%'",
        )
        .all(),
    ).toEqual([{ name: "session_turn_attachments_session" }]);
    before.close();
    after.close();
  });

  it("keeps a file only when its bounds, digest and bytes agree", () => {
    const database = openAt(92);
    database.exec("PRAGMA foreign_keys = OFF");
    expect(() => insert(database)).not.toThrow();
    const refused: readonly Row[] = [
      { ordinal: 4 },
      { name: "" },
      { name: "n".repeat(129) },
      { mediaType: "IMAGE/PNG" },
      { mediaType: "image" },
      { byteLength: 0, content: new Uint8Array() },
      { byteLength: 524_289, content: new Uint8Array(524_289) },
      { byteLength: 2 },
      { sha256: "A".repeat(64) },
      { sha256: "a".repeat(63) },
      { ordinal: 0 },
    ];
    refused.forEach((row) => {
      expect(() => insert(database, row)).toThrow();
    });
    expect(
      database
        .prepare("SELECT count(*) AS n FROM session_turn_attachments")
        .get(),
    ).toEqual({ n: 1 });
    database.close();
  });

  it("refuses a file for a turn that does not exist", () => {
    const database = openAt(92);
    expect(() => insert(database)).toThrow(/FOREIGN KEY/);
    database.close();
  });
});
