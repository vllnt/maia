/**
 * Host-authority Sessions (D-198). `host_authority` is 1 for a Session whose
 * vendor harness runs as the Node's user with no Maia sandbox. It and
 * `permission_mode`, the vendor permission mode or approval policy the caller
 * passed (NULL for the vendor default), stay fixed from creation: a trigger
 * refuses any later change, so a resume or an update never upgrades a
 * sandboxed Session. Every Session created before this migration stays
 * sandboxed.
 */
export const migrationSeventyEightSql = `
ALTER TABLE sessions ADD COLUMN host_authority INTEGER NOT NULL DEFAULT 0
  CHECK (host_authority IN (0, 1));
ALTER TABLE sessions ADD COLUMN permission_mode TEXT
  CHECK (
    permission_mode IS NULL OR (
      host_authority = 1 AND length(permission_mode) BETWEEN 1 AND 32
    )
  );

CREATE TRIGGER sessions_host_authority_immutable
BEFORE UPDATE OF host_authority, permission_mode ON sessions
WHEN NEW.host_authority IS NOT OLD.host_authority
  OR NEW.permission_mode IS NOT OLD.permission_mode
BEGIN
  SELECT RAISE(ABORT, 'session_host_authority_immutable');
END;
`;
