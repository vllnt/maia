/**
 * A Project's knowledge files (PRJ-1b). `project_knowledge_files` holds the
 * sole copy of each file's text, one row per Project and path, with the
 * size and digest the upload promised. `project_knowledge_index` is a
 * trigram full-text index over that text, kept in step by triggers, so a
 * keyword search needs no service and no new dependency. An upload stages its
 * bytes in `project_knowledge_uploads` and `project_knowledge_upload_chunks`
 * until the commit moves whole, digest-checked files into the table above, so
 * a half-sent file never shows.
 */
export const migrationNinetyNineSql = `
CREATE TABLE project_knowledge_files (
  file_id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  path TEXT NOT NULL CHECK (length(CAST(path AS BLOB)) BETWEEN 1 AND 256),
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 0 AND 1048576),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 71 AND sha256 GLOB 'sha256:[0-9a-f]*'),
  content TEXT NOT NULL CHECK (length(CAST(content AS BLOB)) = bytes),
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, path)
) STRICT;

CREATE VIRTUAL TABLE project_knowledge_index USING fts5(
  content,
  content = 'project_knowledge_files',
  content_rowid = 'file_id',
  tokenize = 'trigram'
);

CREATE TRIGGER project_knowledge_files_indexed AFTER INSERT ON project_knowledge_files
BEGIN
  INSERT INTO project_knowledge_index(rowid, content) VALUES (new.file_id, new.content);
END;

CREATE TRIGGER project_knowledge_files_unindexed AFTER DELETE ON project_knowledge_files
BEGIN
  INSERT INTO project_knowledge_index(project_knowledge_index, rowid, content)
  VALUES ('delete', old.file_id, old.content);
END;

CREATE TRIGGER project_knowledge_files_reindexed AFTER UPDATE ON project_knowledge_files
BEGIN
  INSERT INTO project_knowledge_index(project_knowledge_index, rowid, content)
  VALUES ('delete', old.file_id, old.content);
  INSERT INTO project_knowledge_index(rowid, content) VALUES (new.file_id, new.content);
END;

CREATE TABLE project_knowledge_uploads (
  command_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  input_digest TEXT NOT NULL CHECK (
    length(input_digest) = 71 AND input_digest GLOB 'sha256:[0-9a-f]*'
  ),
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
  opened_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX project_knowledge_uploads_project
  ON project_knowledge_uploads(project_id, expires_at);

CREATE TABLE project_knowledge_upload_chunks (
  command_id TEXT NOT NULL REFERENCES project_knowledge_uploads(command_id) ON DELETE RESTRICT,
  path TEXT NOT NULL CHECK (length(CAST(path AS BLOB)) BETWEEN 1 AND 256),
  byte_offset INTEGER NOT NULL CHECK (byte_offset >= 0),
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 524288),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 71 AND sha256 GLOB 'sha256:[0-9a-f]*'),
  data BLOB NOT NULL CHECK (length(data) = byte_length),
  PRIMARY KEY (command_id, path, byte_offset)
) STRICT, WITHOUT ROWID;
`;
