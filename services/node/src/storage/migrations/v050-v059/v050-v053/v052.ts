/**
 * Discovery previews hold Session adoptions alone. The rebuilt table admits
 * no other kind: it keeps open and confirmed adoption previews and drops
 * previews of a retired kind. The journal keeps every receipt, event and
 * Project those previews produced.
 */
export const migrationFiftyTwoSql = `
CREATE TABLE discovery_previews_v52 (
  preview_digest TEXT PRIMARY KEY NOT NULL CHECK (length(preview_digest) = 64),
  kind TEXT NOT NULL CHECK (kind = 'adopt'),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  command_id TEXT UNIQUE NOT NULL CHECK (length(command_id) BETWEEN 1 AND 128),
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'confirmed'))
) STRICT;
INSERT INTO discovery_previews_v52(
  preview_digest, kind, actor_id, command_id, preview_json, expires_at, state
)
SELECT preview_digest, kind, actor_id, command_id, preview_json, expires_at,
  state
FROM discovery_previews WHERE kind = 'adopt';
DROP TABLE discovery_previews;
ALTER TABLE discovery_previews_v52 RENAME TO discovery_previews;
CREATE INDEX discovery_previews_expiry ON discovery_previews(expires_at);
`;
