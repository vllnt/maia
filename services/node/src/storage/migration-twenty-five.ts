export const migrationTwentyFiveSql = `
CREATE UNIQUE INDEX repositories_project_repository
ON repositories(project_id, repository_id);

CREATE TABLE workspace_memberships (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id)
    ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(project_id)
    ON DELETE RESTRICT,
  repository_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, repository_id),
  UNIQUE (workspace_id, project_id, repository_id),
  FOREIGN KEY (project_id, repository_id)
    REFERENCES repositories(project_id, repository_id) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;

CREATE INDEX workspace_memberships_project_repository
ON workspace_memberships(project_id, repository_id, workspace_id);

CREATE TABLE migration_twenty_five_workspace_guard (
  invalid INTEGER NOT NULL CHECK (invalid = 0)
) STRICT;

INSERT INTO migration_twenty_five_workspace_guard(invalid)
SELECT 1 WHERE EXISTS (
  SELECT workspaces.workspace_id
  FROM workspaces
  LEFT JOIN workspace_checkouts
    ON workspace_checkouts.workspace_id = workspaces.workspace_id
    AND workspace_checkouts.role = 'primary'
  GROUP BY workspaces.workspace_id
  HAVING count(workspace_checkouts.checkout_id) <> 1
) OR EXISTS (
  SELECT 1
  FROM workspaces
  JOIN workspace_checkouts
    ON workspace_checkouts.workspace_id = workspaces.workspace_id
    AND workspace_checkouts.role = 'primary'
  JOIN repositories
    ON repositories.repository_id = workspace_checkouts.repository_id
  WHERE repositories.project_id <> workspaces.project_id
);

DROP TABLE migration_twenty_five_workspace_guard;

CREATE TABLE workspace_contexts (
  workspace_id TEXT PRIMARY KEY NOT NULL REFERENCES workspaces(workspace_id)
    ON DELETE RESTRICT,
  selected_project_id TEXT NOT NULL,
  selected_repository_id TEXT NOT NULL,
  context_revision INTEGER NOT NULL CHECK (context_revision >= 1),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id, selected_project_id, selected_repository_id)
    REFERENCES workspace_memberships(workspace_id, project_id, repository_id)
    ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;

CREATE TABLE active_workspace_context (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
  workspace_id TEXT UNIQUE NOT NULL REFERENCES workspace_contexts(workspace_id)
    ON DELETE RESTRICT,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

INSERT INTO workspace_memberships(
  workspace_id, project_id, repository_id, created_at
)
SELECT workspaces.workspace_id, workspaces.project_id,
  workspace_checkouts.repository_id, workspaces.created_at
FROM workspaces
JOIN workspace_checkouts
  ON workspace_checkouts.workspace_id = workspaces.workspace_id
  AND workspace_checkouts.role = 'primary';

INSERT INTO workspace_contexts(
  workspace_id, selected_project_id, selected_repository_id,
  context_revision, updated_at
)
SELECT workspaces.workspace_id, workspaces.project_id,
  workspace_checkouts.repository_id, 1, workspaces.updated_at
FROM workspaces
JOIN workspace_checkouts
  ON workspace_checkouts.workspace_id = workspaces.workspace_id
  AND workspace_checkouts.role = 'primary';

INSERT INTO active_workspace_context(singleton, workspace_id, updated_at)
SELECT 1, workspace_contexts.workspace_id, workspace_contexts.updated_at
FROM workspace_contexts
JOIN workspaces
  ON workspaces.workspace_id = workspace_contexts.workspace_id
ORDER BY workspaces.sequence
LIMIT 1;
`;
