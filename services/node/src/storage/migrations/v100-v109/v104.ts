/**
 * Bot principals (B3): one row per bot, with the digest of its token and never
 * the token. A bot has one role and one of two states: `active` resolves its
 * token, `revoked` is final. A revoke keeps the row as evidence and frees the
 * name, so a name is unique among active bots. A trigger refuses every change
 * but the revoke and every delete, so no path restores or erases a bot.
 */
export const migrationOneHundredFourSql = `
CREATE TABLE node_principals (
  principal_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind = 'bot'),
  name TEXT NOT NULL CHECK (
    length(name) BETWEEN 1 AND 32
    AND name GLOB '[a-z]*'
    AND name NOT GLOB '*[^a-z0-9-]*'
  ),
  role TEXT NOT NULL CHECK (role IN ('operator', 'reader')),
  state TEXT NOT NULL CHECK (state IN ('active', 'revoked')),
  token_digest TEXT NOT NULL UNIQUE CHECK (token_digest GLOB 'sha256:*' AND length(token_digest) = 71),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX node_principals_active_name ON node_principals(name) WHERE state = 'active';
CREATE INDEX node_principals_by_creation ON node_principals(created_at DESC, principal_id);
CREATE TRIGGER node_principals_revoke_only BEFORE UPDATE ON node_principals
WHEN NOT (
  OLD.state = 'active' AND NEW.state = 'revoked'
  AND NEW.principal_id = OLD.principal_id AND NEW.kind = OLD.kind
  AND NEW.name = OLD.name AND NEW.role = OLD.role
  AND NEW.token_digest = OLD.token_digest AND NEW.created_at = OLD.created_at
)
BEGIN SELECT RAISE(ABORT, 'A bot principal only ends: revoke is its one change'); END;
CREATE TRIGGER node_principals_never_deleted BEFORE DELETE ON node_principals
BEGIN SELECT RAISE(ABORT, 'Bot principals are evidence, never deleted'); END;
`;
