import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-22T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const tableNames = (database: DatabaseSync): readonly string[] =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) => String(table.name));

const insertProject = (database: DatabaseSync, projectId: string): void => {
  database
    .prepare(
      `INSERT OR IGNORE INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_a', 'Workspace', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES (?, 'Project', 1, ?, ?, 'container_a')`,
    )
    .run(projectId, now, now);
};

type FileValues = {
  readonly bytes?: number;
  readonly content?: string;
  readonly path?: string;
  readonly projectId?: string;
  readonly sha256?: string;
};

const insertFile = (database: DatabaseSync, values: FileValues = {}): void => {
  const content = values.content ?? "the launch code is blue";
  database
    .prepare(
      `INSERT INTO project_knowledge_files(project_id, path, bytes, sha256, content, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.projectId ?? "project_a",
      values.path ?? "notes/plan.md",
      values.bytes ?? Buffer.byteLength(content, "utf8"),
      values.sha256 ?? digest,
      content,
      now,
    );
};

const matches = (database: DatabaseSync, term: string): readonly string[] =>
  database
    .prepare(
      `SELECT f.path AS path FROM project_knowledge_index
         JOIN project_knowledge_files f ON f.file_id = project_knowledge_index.rowid
        WHERE project_knowledge_index MATCH ? ORDER BY f.path`,
    )
    .all(`"${term}"`)
    .map((row) => String(row.path));

const insertUpload = (
  database: DatabaseSync,
  commandId = "command_a",
): void => {
  database
    .prepare(
      `INSERT INTO project_knowledge_uploads(command_id, project_id, actor_id,
         expected_revision, input_digest, manifest_json, opened_at, expires_at)
       VALUES (?, 'project_a', 'actor_local_user', 0, ?, '[]', ?, ?)`,
    )
    .run(commandId, digest, now, now);
};

type ChunkValues = {
  readonly byteLength?: number;
  readonly byteOffset?: number;
  readonly data?: Uint8Array;
  readonly sha256?: string;
};

const insertChunk = (
  database: DatabaseSync,
  values: ChunkValues = {},
): void => {
  const data = values.data ?? Buffer.from("abcd");
  database
    .prepare(
      `INSERT INTO project_knowledge_upload_chunks(command_id, path, byte_offset,
         byte_length, sha256, data)
       VALUES ('command_a', 'notes/plan.md', ?, ?, ?, ?)`,
    )
    .run(
      values.byteOffset ?? 0,
      values.byteLength ?? data.byteLength,
      values.sha256 ?? digest,
      data,
    );
};

describe("migration 99", () => {
  it("adds the empty knowledge tables and leaves the earlier schema alone", () => {
    const before = migrated(98);
    expect(tableNames(before)).not.toContain("project_knowledge_files");
    applyMigrations(before, 99, now);
    expect(tableNames(before)).toEqual(
      expect.arrayContaining([
        "project_knowledge_files",
        "project_knowledge_index",
        "project_knowledge_upload_chunks",
        "project_knowledge_uploads",
      ]),
    );
    expect(
      before.prepare("SELECT count(*) AS n FROM project_knowledge_files").get(),
    ).toEqual({ n: 0 });
  });

  it("keeps one file per Project and path and refuses a Project that does not exist", () => {
    const database = migrated(99);
    expect(() => {
      insertFile(database);
    }).toThrow(/FOREIGN KEY/u);
    insertProject(database, "project_a");
    insertProject(database, "project_b");
    insertFile(database);
    expect(() => {
      insertFile(database);
    }).toThrow(/UNIQUE/u);
    expect(() => {
      insertFile(database, { projectId: "project_b" });
    }).not.toThrow();
  });

  it("refuses a Project row that still holds knowledge files", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    insertFile(database);
    expect(() =>
      database
        .prepare("DELETE FROM projects WHERE project_id = 'project_a'")
        .run(),
    ).toThrow(/FOREIGN KEY/u);
  });

  it("refuses a size that is not the stored byte count, an oversized file and a malformed digest", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    expect(() => {
      insertFile(database, { bytes: 3, content: "four" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertFile(database, { bytes: 1, content: "é" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertFile(database, { bytes: 2, content: "é", path: "utf8.md" });
    }).not.toThrow();
    expect(() => {
      insertFile(database, { content: "x".repeat(1_048_577), path: "big.md" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertFile(database, {
        content: "x".repeat(1_048_576),
        path: "limit.md",
      });
    }).not.toThrow();
    expect(() => {
      insertFile(database, { path: "digest.md", sha256: "sha256:XYZ" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertFile(database, { content: "", path: "empty.md" });
    }).not.toThrow();
  });

  it("refuses an empty path and a path over 256 bytes", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    expect(() => {
      insertFile(database, { path: "" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertFile(database, { path: "p".repeat(257) });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertFile(database, { path: "p".repeat(256) });
    }).not.toThrow();
  });

  it("indexes inserted text and follows an update and a delete", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    insertFile(database);
    expect(matches(database, "launch code")).toEqual(["notes/plan.md"]);
    expect(matches(database, "LAUNCH")).toEqual(["notes/plan.md"]);
    database
      .prepare(
        `UPDATE project_knowledge_files
            SET content = 'the key is green', bytes = 16 WHERE path = 'notes/plan.md'`,
      )
      .run();
    expect(matches(database, "launch code")).toEqual([]);
    expect(matches(database, "key is green")).toEqual(["notes/plan.md"]);
    database.prepare("DELETE FROM project_knowledge_files").run();
    expect(matches(database, "key is green")).toEqual([]);
  });

  it("refuses a chunk of another size than its bytes, an empty chunk, one over 512 KiB and a malformed digest", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    insertUpload(database);
    expect(() => {
      insertChunk(database, { byteLength: 5 });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertChunk(database, { data: Buffer.alloc(0) });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertChunk(database, { data: Buffer.alloc(524_289) });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertChunk(database, { sha256: "sha256:XYZ" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertChunk(database, { data: Buffer.alloc(524_288) });
    }).not.toThrow();
  });

  it("stores each chunk once per upload, path and offset and keeps an upload that still has chunks", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    expect(() => {
      insertChunk(database);
    }).toThrow(/FOREIGN KEY/u);
    insertUpload(database);
    insertChunk(database);
    expect(() => {
      insertChunk(database);
    }).toThrow(/UNIQUE|PRIMARY/u);
    expect(() => {
      insertChunk(database, { byteOffset: 4 });
    }).not.toThrow();
    expect(() =>
      database
        .prepare(
          "DELETE FROM project_knowledge_uploads WHERE command_id = 'command_a'",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/u);
  });

  it("refuses a manifest that is not JSON", () => {
    const database = migrated(99);
    insertProject(database, "project_a");
    expect(() =>
      database
        .prepare(
          `INSERT INTO project_knowledge_uploads(command_id, project_id, actor_id,
             expected_revision, input_digest, manifest_json, opened_at, expires_at)
           VALUES ('command_b', 'project_a', 'actor_local_user', 0, ?, 'not json', ?, ?)`,
        )
        .run(digest, now, now),
    ).toThrow(/CHECK/u);
  });
});
