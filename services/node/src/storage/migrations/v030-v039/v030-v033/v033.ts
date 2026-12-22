export const migrationThirtyThreeSql = `
CREATE TABLE project_context_notes (
  note_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  attribution TEXT NOT NULL CHECK (attribution = 'user'),
  body TEXT NOT NULL CHECK (
    instr(body, char(0)) = 0 AND length(CAST(body AS BLOB)) BETWEEN 1 AND 4096
  ),
  command_id TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, sequence),
  UNIQUE (project_id, note_id)
) STRICT;

CREATE TRIGGER project_context_notes_immutable_update
BEFORE UPDATE ON project_context_notes
BEGIN
  SELECT RAISE(ABORT, 'Project context notes are immutable');
END;

CREATE TRIGGER project_context_notes_immutable_delete
BEFORE DELETE ON project_context_notes
BEGIN
  SELECT RAISE(ABORT, 'Project context notes are retained');
END;
`;
