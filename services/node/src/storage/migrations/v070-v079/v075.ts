/** Widen account caps without rebuilding referenced tables or changing identities. */
export const migrationSeventyFiveSql = `
ALTER TABLE connections ADD COLUMN session_capacity INTEGER NOT NULL DEFAULT 2
  CHECK (session_capacity BETWEEN 1 AND 64);
DROP TRIGGER connections_revision_advances;
UPDATE connections SET session_capacity = max_concurrent_sessions;
ALTER TABLE connections DROP COLUMN max_concurrent_sessions;
ALTER TABLE connections RENAME COLUMN session_capacity TO max_concurrent_sessions;
CREATE TRIGGER connections_revision_advances BEFORE UPDATE ON connections
WHEN NEW.revision <> OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
BEGIN SELECT RAISE(ABORT, 'connection revision must advance by one'); END;
`;
