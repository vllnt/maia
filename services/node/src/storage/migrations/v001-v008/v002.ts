export const migrationTwoSql = `
CREATE TABLE configuration_snapshots (
  snapshot_id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'project')),
  scope_id TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  resolved_json TEXT NOT NULL CHECK (json_valid(resolved_json)),
  provenance_json TEXT NOT NULL CHECK (json_valid(provenance_json)),
  created_at TEXT NOT NULL,
  UNIQUE (scope, scope_id, content_digest)
) STRICT;
`;
