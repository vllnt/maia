/**
 * Connection grants and pools. A grant offers one account to one Project or
 * Workspace; a pool names how that scope picks among its granted accounts.
 * Rows stay: a revoke keeps its grant and an `off` pool keeps its row, so a
 * compare-and-set revision never repeats.
 *
 * Before this migration every account served every Session. A Node with one
 * Workspace grants each existing account to it, so an upgrade keeps working
 * Sessions working. A Node with none or two or more Workspaces grants nothing: on
 * a multi-org Node one org could spend another org's account. An operator
 * grants each account on purpose, and so does any account added later.
 */
export const migrationSixtyEightSql = `
CREATE TABLE connection_grants (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  grant_id TEXT UNIQUE NOT NULL CHECK (
    length(grant_id) = 38 AND substr(grant_id, 1, 6) = 'grant_'
    AND substr(grant_id, 7) NOT GLOB '*[^a-f0-9]*'
  ),
  connection_id TEXT NOT NULL REFERENCES connections(connection_id) ON DELETE RESTRICT,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'workspace')),
  scope_id TEXT NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 128),
  state TEXT NOT NULL CHECK (state IN ('active', 'revoked')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (connection_id, scope_kind, scope_id),
  CHECK ((state = 'active') = (revision % 2 = 1))
) STRICT;
CREATE INDEX connection_grants_scope ON connection_grants(scope_kind, scope_id, state);

CREATE TRIGGER connection_grants_identity_immutable
BEFORE UPDATE OF grant_id, connection_id, scope_kind, scope_id, created_at ON connection_grants
BEGIN SELECT RAISE(ABORT, 'A Connection grant keeps its identity'); END;
CREATE TRIGGER connection_grants_never_deleted BEFORE DELETE ON connection_grants
BEGIN SELECT RAISE(ABORT, 'A Connection grant is revoked, never deleted'); END;

CREATE TABLE connection_pools (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  pool_id TEXT UNIQUE NOT NULL CHECK (
    length(pool_id) = 37 AND substr(pool_id, 1, 5) = 'pool_'
    AND substr(pool_id, 6) NOT GLOB '*[^a-f0-9]*'
  ),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'workspace')),
  scope_id TEXT NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 128),
  mode TEXT NOT NULL CHECK (mode IN ('off', 'rotate', 'single')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (scope_kind, scope_id)
) STRICT;

CREATE TRIGGER connection_pools_identity_immutable
BEFORE UPDATE OF pool_id, scope_kind, scope_id, created_at ON connection_pools
BEGIN SELECT RAISE(ABORT, 'A Connection pool keeps its identity'); END;
CREATE TRIGGER connection_pools_never_deleted BEFORE DELETE ON connection_pools
BEGIN SELECT RAISE(ABORT, 'A Connection pool is set to off, never deleted'); END;

CREATE TABLE connection_pool_members (
  pool_id TEXT NOT NULL REFERENCES connection_pools(pool_id) ON DELETE RESTRICT,
  connection_id TEXT NOT NULL REFERENCES connections(connection_id) ON DELETE RESTRICT,
  PRIMARY KEY (pool_id, connection_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE connection_access_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX connection_access_previews_expiry ON connection_access_previews(expires_at);

INSERT INTO connection_grants(
  grant_id, connection_id, scope_kind, scope_id, state, revision, created_at, updated_at
)
SELECT 'grant_' || lower(hex(randomblob(16))), connections.connection_id, 'workspace',
  containers.container_id, 'active', 1,
  max(connections.created_at, containers.created_at),
  max(connections.created_at, containers.created_at)
FROM connections CROSS JOIN containers
WHERE (SELECT count(*) FROM containers) = 1
ORDER BY connections.sequence, containers.sequence;

INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
SELECT 'connection_grant', grant_id, revision FROM connection_grants;
`;
