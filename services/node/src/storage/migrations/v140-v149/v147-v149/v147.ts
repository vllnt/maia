/**
 * A turn a Node stop cut continues as the same turn after the restart. Its
 * runtime gets a note in place of the person's input, which the row keeps
 * unchanged; the note is absent on every turn no stop cut. A row records
 * each continuation, so the cap on automatic resumes per hour counts them all.
 */
export const migrationOneHundredFortySevenSql = `
ALTER TABLE session_turns ADD COLUMN resume_text TEXT
  CHECK (resume_text IS NULL OR
    length(CAST(resume_text AS BLOB)) BETWEEN 1 AND 16384);

CREATE TABLE session_turn_resumes (
  turn_id TEXT NOT NULL REFERENCES session_turns(turn_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  resumed_at TEXT NOT NULL,
  PRIMARY KEY (turn_id, resumed_at)
) STRICT, WITHOUT ROWID;

CREATE INDEX session_turn_resumes_by_session
ON session_turn_resumes (session_id, resumed_at);
`;
