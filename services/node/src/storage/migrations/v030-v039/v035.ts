export const migrationThirtyFiveSql = `
CREATE TABLE containers (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  container_id TEXT UNIQUE NOT NULL CHECK (
    length(container_id) BETWEEN 11 AND 128
    AND substr(container_id, 1, 10) = 'container_'
    AND substr(container_id, 11) NOT GLOB '*[^A-Za-z0-9_-]*'
  ),
  name TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE container_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('container.create.confirm', 'container.rename.confirm')),
  container_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  name TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX container_previews_expiry ON container_previews(expires_at);

ALTER TABLE projects ADD COLUMN container_id TEXT NOT NULL DEFAULT '!maia:v35:unresolved!';

CREATE TABLE migration_thirty_five_guard (invalid INTEGER NOT NULL CHECK (invalid = 0)) STRICT;
INSERT INTO migration_thirty_five_guard
SELECT 1 FROM projects WHERE substr(project_id, 1, 8) <> 'project_'
  OR length(project_id) NOT BETWEEN 9 AND 126
  OR substr(project_id, 9) GLOB '*[^A-Za-z0-9_-]*' LIMIT 1;

INSERT INTO containers(container_id, name, revision, created_at, updated_at)
SELECT 'container_' || substr(project_id, 9), name, 1, created_at, updated_at
FROM projects ORDER BY sequence;
UPDATE projects SET container_id = 'container_' || substr(project_id, 9);
INSERT INTO migration_thirty_five_guard
SELECT 1 FROM projects WHERE NOT EXISTS
  (SELECT 1 FROM containers WHERE containers.container_id = projects.container_id) LIMIT 1;
DROP TABLE migration_thirty_five_guard;

CREATE INDEX projects_container_sequence ON projects(container_id, sequence);
CREATE TRIGGER projects_container_insert BEFORE INSERT ON projects
WHEN NOT EXISTS (SELECT 1 FROM containers WHERE container_id = NEW.container_id)
BEGIN SELECT RAISE(ABORT, 'Project container is required'); END;
CREATE TRIGGER projects_container_update BEFORE UPDATE OF container_id ON projects
WHEN NOT EXISTS (SELECT 1 FROM containers WHERE container_id = NEW.container_id)
BEGIN SELECT RAISE(ABORT, 'Project container is required'); END;
CREATE TRIGGER containers_restrict_delete BEFORE DELETE ON containers
WHEN EXISTS (SELECT 1 FROM projects WHERE container_id = OLD.container_id)
BEGIN SELECT RAISE(ABORT, 'Container has Projects'); END;
CREATE TRIGGER containers_identity_immutable BEFORE UPDATE OF container_id ON containers
WHEN NEW.container_id <> OLD.container_id
BEGIN SELECT RAISE(ABORT, 'Container identity is immutable'); END;

INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
SELECT 'container', container_id, revision FROM containers;
`;
