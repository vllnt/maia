/**
 * A Project's instructions (PRJ-1a). `project_instructions` holds at most one
 * row per Project: its current instructions text, replaced in place at an
 * exact revision. An empty text is a cleared document that keeps its row, so
 * the revision keeps counting and is never reused. The row holds the sole copy
 * of the text: the journal, the receipt and the event carry the digest and the
 * revision, never the text.
 */
export const migrationNinetySixSql = `
CREATE TABLE project_instructions (
  project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  text TEXT NOT NULL CHECK (length(CAST(text AS BLOB)) <= 16384),
  digest TEXT NOT NULL CHECK (length(digest) = 71 AND digest GLOB 'sha256:[0-9a-f]*'),
  updated_at TEXT NOT NULL,
  command_id TEXT NOT NULL
) STRICT, WITHOUT ROWID;
`;
