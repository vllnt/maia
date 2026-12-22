export const migrationThirtyEightSql = `
CREATE TABLE connections (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK (sequence > 0),
  connection_id TEXT UNIQUE NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 128),
  name TEXT UNIQUE NOT NULL CHECK (
    length(name) BETWEEN 1 AND 63 AND name GLOB '[a-z]*' AND name NOT GLOB '*[^a-z0-9-]*'
  ),
  executor TEXT NOT NULL CHECK (executor IN ('claude-code', 'codex-cli')),
  config_root_kind TEXT NOT NULL CHECK (config_root_kind IN ('maia-managed', 'system-default')),
  config_root_path TEXT,
  state TEXT NOT NULL CHECK (state IN ('disabled', 'enabled')),
  max_concurrent_sessions INTEGER NOT NULL CHECK (max_concurrent_sessions BETWEEN 1 AND 16),
  limited_until TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL CHECK (updated_at >= created_at),
  CHECK (
    (config_root_kind = 'maia-managed' AND config_root_path IS NOT NULL
      AND length(config_root_path) BETWEEN 2 AND 4096)
    OR (config_root_kind = 'system-default' AND config_root_path IS NULL)
  )
) STRICT;
CREATE UNIQUE INDEX connections_single_system_default
  ON connections(executor) WHERE config_root_kind = 'system-default';

CREATE TRIGGER connections_identity_immutable
BEFORE UPDATE OF sequence, connection_id, name, executor, config_root_kind, config_root_path, created_at
ON connections
BEGIN SELECT RAISE(ABORT, 'connection identity is immutable'); END;
CREATE TRIGGER connections_revision_advances BEFORE UPDATE ON connections
WHEN NEW.revision <> OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
BEGIN SELECT RAISE(ABORT, 'connection revision must advance by one'); END;
CREATE TRIGGER connections_retained BEFORE DELETE ON connections
BEGIN SELECT RAISE(ABORT, 'connections are disabled, never deleted'); END;
`;
