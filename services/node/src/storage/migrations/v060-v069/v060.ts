const tableNames = [
  "control_node_identities",
  "team_users",
  "team_devices",
  "team_client_registrations",
  "team_workspaces",
  "team_workspace_user_memberships",
  "team_workspace_device_memberships",
  "team_client_active_contexts",
] as const;

const neverDeletedSql = tableNames
  .map(
    (name) => `
CREATE TRIGGER ${name}_never_deleted
BEFORE DELETE ON ${name}
BEGIN
  SELECT RAISE(ABORT, 'Team Workspace identity rows are never deleted.');
END;`,
  )
  .join("\n");

export const migrationSixtySql = `
CREATE TABLE control_node_identities (
  slot INTEGER PRIMARY KEY NOT NULL CHECK (slot = 1),
  node_id TEXT NOT NULL UNIQUE,
  node_epoch TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE team_users (
  user_id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL CHECK (length(display_name) >= 1),
  state TEXT NOT NULL CHECK (state = 'active'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE team_devices (
  device_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES team_users(user_id),
  authentication_kind TEXT NOT NULL
    CHECK (authentication_kind = 'local-os-profile-owner'),
  state TEXT NOT NULL CHECK (state = 'active'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE team_client_registrations (
  client_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES team_devices(device_id),
  kind TEXT NOT NULL CHECK (kind = 'cli'),
  state TEXT NOT NULL CHECK (state = 'active'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE team_workspaces (
  team_workspace_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind = 'team-workspace'),
  name TEXT NOT NULL CHECK (length(name) >= 1),
  state TEXT NOT NULL CHECK (state = 'active'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE team_workspace_user_memberships (
  team_workspace_id TEXT NOT NULL REFERENCES team_workspaces(team_workspace_id),
  user_id TEXT NOT NULL REFERENCES team_users(user_id),
  role TEXT NOT NULL CHECK (role = 'owner'),
  state TEXT NOT NULL CHECK (state = 'active'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (team_workspace_id, user_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE team_workspace_device_memberships (
  team_workspace_id TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES team_devices(device_id),
  user_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state = 'active'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (team_workspace_id, device_id),
  FOREIGN KEY (team_workspace_id, user_id)
    REFERENCES team_workspace_user_memberships(team_workspace_id, user_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE team_client_active_contexts (
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL REFERENCES team_client_registrations(client_id),
  team_workspace_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id),
  FOREIGN KEY (team_workspace_id, user_id)
    REFERENCES team_workspace_user_memberships(team_workspace_id, user_id)
) STRICT, WITHOUT ROWID;
${neverDeletedSql}
`;
