/**
 * Remote Node register (D-176): a preview may now bind
 * `node.remote.register.confirm`. SQLite cannot change a column check in
 * place, so the preview table is rebuilt with its rows; a preview lives two
 * minutes.
 */
export const migrationSixtySixSql = `
CREATE TABLE remote_node_previews_next (
  proof_digest TEXT PRIMARY KEY NOT NULL CHECK (
    length(proof_digest) = 64 AND proof_digest NOT GLOB '*[^a-f0-9]*'
  ),
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (
    method IN (
      'node.remote.register.confirm', 'node.remote.install.confirm',
      'node.remote.remove.confirm'
    )
  ),
  name TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  plan_json TEXT CHECK (plan_json IS NULL OR json_valid(plan_json)),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
INSERT INTO remote_node_previews_next SELECT proof_digest, actor_id,
  command_id, method, name, input_digest, expected_revision, plan_json,
  issued_at, expires_at FROM remote_node_previews;
DROP TABLE remote_node_previews;
ALTER TABLE remote_node_previews_next RENAME TO remote_node_previews;
CREATE INDEX remote_node_previews_expiry ON remote_node_previews(expires_at);
`;
