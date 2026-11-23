/**
 * A Session's goal (GOAL-1a, GOAL-1b). `session_goals` holds at most one row
 * per Session: its current goal text, replaced in place at an exact revision.
 * A cleared goal keeps its row with no text, so the revision keeps counting
 * and is never reused. The row holds the sole copy of the text: the journal
 * and the event carry the digest and the revision, never the text.
 */
export const migrationNinetySql = `
CREATE TABLE session_goals (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  text TEXT CHECK (text IS NULL OR length(CAST(text AS BLOB)) BETWEEN 1 AND 131072),
  digest TEXT CHECK (
    digest IS NULL OR (length(digest) = 71 AND digest GLOB 'sha256:[0-9a-f]*')
  ),
  set_at TEXT,
  updated_at TEXT NOT NULL,
  CHECK ((text IS NULL) = (digest IS NULL) AND (text IS NULL) = (set_at IS NULL))
) STRICT, WITHOUT ROWID;
`;
