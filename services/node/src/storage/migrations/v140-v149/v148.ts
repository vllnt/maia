/**
 * A Project's linked repositories and folders (PROJECT-LINKS). Each Node
 * holds the links made on it, scoped by Workspace and Project ID; a Project
 * registered on another Node has no row in `projects` here, so no foreign key
 * binds them. `target_key` makes one row per target: a repository's
 * lower-cased `host/owner/name`, or a folder's path. An unlink keeps the row
 * as evidence, and linking the target again revives it at the next revision.
 * A preview holds the one open proof of an actor's command.
 */
export const migrationOneHundredFortyEightSql = `
CREATE TABLE project_links (
  link_id TEXT PRIMARY KEY NOT NULL CHECK (
    length(link_id) = 37 AND substr(link_id, 1, 5) = 'link_'
    AND substr(link_id, 6) NOT GLOB '*[^0-9a-f]*'
  ),
  container_id TEXT NOT NULL CHECK (
    length(container_id) BETWEEN 11 AND 128
    AND substr(container_id, 1, 10) = 'container_'
    AND substr(container_id, 11) NOT GLOB '*[^A-Za-z0-9_-]*'
  ),
  project_id TEXT NOT NULL CHECK (
    length(project_id) BETWEEN 9 AND 128
    AND substr(project_id, 1, 8) = 'project_'
    AND substr(project_id, 9) NOT GLOB '*[^A-Za-z0-9_-]*'
  ),
  kind TEXT NOT NULL CHECK (kind IN ('repo', 'folder')),
  target_key TEXT NOT NULL CHECK (length(CAST(target_key AS BLOB)) BETWEEN 1 AND 4096),
  target_json TEXT NOT NULL CHECK (
    json_valid(target_json) AND json_extract(target_json, '$.kind') = kind
    AND length(CAST(target_json AS BLOB)) <= 8192
  ),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (container_id, project_id, kind, target_key)
) STRICT, WITHOUT ROWID;
CREATE INDEX project_links_scope
  ON project_links(container_id, project_id, state, created_at);

CREATE TABLE project_link_previews (
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  proof_digest TEXT UNIQUE NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, command_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX project_link_previews_expiry ON project_link_previews(expires_at);
`;
