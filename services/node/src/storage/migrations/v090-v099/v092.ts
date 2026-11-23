/**
 * A turn's attachments (S8, D-262): the files `turn.send` carried, stored with
 * their Session so the executor reads the bytes the person sent. The bounds
 * are the protocol's at this version, spelled out so a later protocol change
 * cannot alter this migration: at most 4 files of 512 KiB each, a name of 1 to
 * 128 characters and a media type in the syntax `type/subtype`. The allow-list
 * of types and the size cap that bind a send are Node settings, which the Node
 * checks before it writes a row: a refused file never reaches this table. Every
 * row names its Session and its turn, and the database refuses to delete
 * either while a file refers to it.
 */
export const migrationNinetyTwoSql = `
CREATE TABLE session_turn_attachments (
  turn_id TEXT NOT NULL REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 3),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  media_type TEXT NOT NULL CHECK (
    length(media_type) BETWEEN 3 AND 127 AND media_type GLOB '[a-z]*/[a-z]*'
    AND media_type NOT GLOB '*[^a-z0-9/.+-]*'
  ),
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 524288),
  sha256 TEXT NOT NULL CHECK (
    length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  content BLOB NOT NULL CHECK (length(content) = byte_length),
  PRIMARY KEY (turn_id, ordinal)
) STRICT, WITHOUT ROWID;

CREATE INDEX session_turn_attachments_session
  ON session_turn_attachments(session_id, turn_id);
`;
