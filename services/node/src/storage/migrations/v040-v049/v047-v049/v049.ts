/**
 * Session adoption and discovery previews. An adoption claims one native
 * Claude Code or Codex session for one Maia Session and no other, so Maia never
 * resumes the same native session twice. A preview stores the exact input a
 * person confirms; the row keeps its command ID after use so a repeated
 * confirmation replays the receipt.
 */
export const migrationFortyNineSql = `
CREATE TABLE session_adoptions (
  executor TEXT NOT NULL CHECK (executor IN ('claude-code', 'codex-cli')),
  native_id TEXT NOT NULL CHECK (
    length(native_id) BETWEEN 1 AND 128 AND
    native_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  session_id TEXT UNIQUE NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  working_directory_origin TEXT NOT NULL CHECK (
    working_directory_origin IN ('original', 'relocated')
  ),
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  PRIMARY KEY (executor, native_id)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER session_adoptions_immutable_update
BEFORE UPDATE ON session_adoptions
BEGIN SELECT RAISE(ABORT, 'Session adoption is immutable'); END;
CREATE TRIGGER session_adoptions_immutable_delete
BEFORE DELETE ON session_adoptions
BEGIN SELECT RAISE(ABORT, 'Session adoption is immutable'); END;

CREATE TABLE discovery_previews (
  preview_digest TEXT PRIMARY KEY NOT NULL CHECK (length(preview_digest) = 64),
  kind TEXT NOT NULL CHECK (kind IN ('adopt', 't3import')),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  command_id TEXT UNIQUE NOT NULL CHECK (length(command_id) BETWEEN 1 AND 128),
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'confirmed'))
) STRICT;
CREATE INDEX discovery_previews_expiry ON discovery_previews(expires_at);
`;
