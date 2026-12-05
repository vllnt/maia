/**
 * Goal versions (T3 row 10). A set or an update of a Session's goal makes a
 * new version, numbered per Session from 1 and kept across a clear;
 * `session_goals.version` names the current one. `session_goal_versions`
 * keeps each version's text, digest, definition of done (each line's text and
 * check, without its mark) and who set it. A goal set before this migration
 * becomes version 1, with no actor.
 */
export const migrationOneHundredThirtyThreeSql = `
ALTER TABLE session_goals ADD COLUMN version INTEGER NOT NULL DEFAULT 1
  CHECK (version >= 1);
CREATE TABLE session_goal_versions (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version >= 1),
  text TEXT NOT NULL CHECK (length(CAST(text AS BLOB)) BETWEEN 1 AND 131072),
  digest TEXT NOT NULL CHECK (length(digest) = 71 AND digest GLOB 'sha256:[0-9a-f]*'),
  dod_json TEXT NOT NULL
    CHECK (json_valid(dod_json) AND json_type(dod_json) = 'array' AND json_array_length(dod_json) <= 32),
  set_at TEXT NOT NULL,
  set_by TEXT CHECK (set_by IS NULL OR length(set_by) > 0),
  PRIMARY KEY (session_id, version)
) STRICT, WITHOUT ROWID;
INSERT INTO session_goal_versions(session_id, version, text, digest, dod_json, set_at)
  SELECT session_id, 1, text, digest,
    (SELECT json_group_array(json_object('text', json_extract(line.value, '$.text')))
       FROM json_each(session_goals.dod_json) AS line),
    set_at
  FROM session_goals WHERE text IS NOT NULL;
`;
