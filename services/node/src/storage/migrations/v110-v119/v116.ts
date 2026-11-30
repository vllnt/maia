/**
 * A claim on a native session says who writes it, and a detach releases it
 * (COE-1a, D-426). `session_adoptions` stays the one claim table: `writer` is
 * `maia` for a session that had ended when Maia attached it, as every earlier
 * row was, and `external` for one another driver still held. A detach deletes
 * the claim and leaves `session_detachments`, one row for the Session's life:
 * a new Session can attach the native session, and this one never resumes it.
 * The claim stays immutable to an update; a delete needs that row first.
 */
export const migrationOneHundredSixteenSql = `
ALTER TABLE session_adoptions ADD COLUMN writer TEXT NOT NULL DEFAULT 'maia'
  CHECK (writer IN ('maia', 'external'));

CREATE TABLE session_detachments (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  executor TEXT NOT NULL CHECK (executor IN ('claude-code', 'codex-cli')),
  native_id TEXT NOT NULL CHECK (
    length(native_id) BETWEEN 1 AND 128 AND
    native_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  writer TEXT NOT NULL CHECK (writer IN ('maia', 'external')),
  attached_by TEXT NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  detached_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TRIGGER session_detachments_immutable_update
BEFORE UPDATE ON session_detachments
BEGIN SELECT RAISE(ABORT, 'Session detachment is immutable'); END;
CREATE TRIGGER session_detachments_immutable_delete
BEFORE DELETE ON session_detachments
BEGIN SELECT RAISE(ABORT, 'Session detachment is immutable'); END;

DROP TRIGGER session_adoptions_immutable_delete;
CREATE TRIGGER session_adoptions_delete_needs_detachment
BEFORE DELETE ON session_adoptions
WHEN NOT EXISTS (
  SELECT 1 FROM session_detachments
  WHERE session_detachments.session_id = OLD.session_id
)
BEGIN SELECT RAISE(ABORT, 'Session adoption is released by a detachment alone'); END;
`;
