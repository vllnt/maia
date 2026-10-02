/**
 * The remote Nodes this Node installed over SSH (S14). A row keeps the
 * registered name, its SSH host, root and profile, its state and the
 * protocol record; its revision mirrors the `remote_node` aggregate in the
 * command journal. A removed Node keeps its row, so its name and receipts
 * stay readable; one live row per host, root and profile. A preview row
 * holds the digest of a confirmation proof, never the proof itself.
 */
export const migrationFiftyOneSql = `
CREATE TABLE remote_nodes (
  name TEXT PRIMARY KEY NOT NULL CHECK (
    length(name) BETWEEN 1 AND 63
    AND name NOT GLOB '*[^a-z0-9-]*'
    AND name NOT GLOB '-*'
  ),
  host TEXT NOT NULL CHECK (
    length(host) BETWEEN 1 AND 253
    AND host NOT GLOB '*[^A-Za-z0-9._@-]*'
    AND host NOT GLOB '-*'
  ),
  root TEXT NOT NULL CHECK (length(root) BETWEEN 2 AND 512 AND root GLOB '/*'),
  profile TEXT NOT NULL CHECK (length(profile) BETWEEN 1 AND 64),
  state TEXT NOT NULL CHECK (
    state IN (
      'installing', 'ready', 'install_failed', 'removing', 'removed',
      'remove_failed'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  job_command_id TEXT NOT NULL CHECK (length(job_command_id) BETWEEN 1 AND 128),
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX remote_nodes_live_target
  ON remote_nodes(host, root, profile) WHERE state != 'removed';

CREATE TABLE remote_node_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL CHECK (
    length(proof_digest) = 64 AND proof_digest NOT GLOB '*[^a-f0-9]*'
  ),
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (
    method IN ('node.remote.install.confirm', 'node.remote.remove.confirm')
  ),
  name TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  plan_json TEXT CHECK (plan_json IS NULL OR json_valid(plan_json)),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX remote_node_previews_expiry ON remote_node_previews(expires_at);
`;
