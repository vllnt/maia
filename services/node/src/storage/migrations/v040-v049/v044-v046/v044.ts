/**
 * Emergency holds. A hold names exact Projects and accounts; admission reads
 * the active rows, and a release keeps the hold and its targets as evidence.
 */
export const migrationFortyFourSql = `
CREATE TABLE holds (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  hold_id TEXT UNIQUE NOT NULL CHECK (
    length(hold_id) = 37 AND substr(hold_id, 1, 5) = 'hold_'
    AND substr(hold_id, 6) NOT GLOB '*[^a-f0-9]*'
  ),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 128),
  running TEXT NOT NULL CHECK (running IN ('keep', 'stop')),
  state TEXT NOT NULL CHECK (state IN ('active', 'released')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX holds_state_sequence ON holds(state, sequence);

CREATE TABLE hold_targets (
  hold_id TEXT NOT NULL REFERENCES holds(hold_id) ON DELETE RESTRICT,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('connection', 'project')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 128),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 63),
  PRIMARY KEY (hold_id, target_kind, target_id),
  UNIQUE (hold_id, position)
) STRICT, WITHOUT ROWID;
CREATE INDEX hold_targets_target ON hold_targets(target_kind, target_id);

CREATE TRIGGER holds_identity_immutable BEFORE UPDATE OF hold_id ON holds
WHEN NEW.hold_id <> OLD.hold_id
BEGIN SELECT RAISE(ABORT, 'Hold identity is immutable'); END;
CREATE TRIGGER holds_release_final BEFORE UPDATE OF state ON holds
WHEN OLD.state = 'released'
BEGIN SELECT RAISE(ABORT, 'A released hold stays released'); END;
CREATE TRIGGER hold_targets_immutable BEFORE UPDATE ON hold_targets
BEGIN SELECT RAISE(ABORT, 'Hold targets are immutable'); END;

CREATE TABLE hold_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX hold_previews_expiry ON hold_previews(expires_at);
`;
