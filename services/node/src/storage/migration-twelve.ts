export const migrationTwelveSql = `
CREATE TABLE execution_provider_descriptors (
  provider_id TEXT PRIMARY KEY NOT NULL,
  provider_kind TEXT NOT NULL CHECK (provider_kind = 'local-host'),
  deployment_mode TEXT NOT NULL CHECK (deployment_mode = 'agentless'),
  trust_class TEXT NOT NULL CHECK (trust_class = 'trusted_host'),
  binding_state TEXT NOT NULL CHECK (binding_state = 'unavailable'),
  unavailable_reason TEXT NOT NULL CHECK (
    unavailable_reason = 'local_provider_unbound'
  ),
  built_in INTEGER NOT NULL CHECK (built_in = 1),
  release_qualified INTEGER NOT NULL CHECK (release_qualified = 0),
  revision INTEGER NOT NULL CHECK (revision = 1)
) STRICT, WITHOUT ROWID;

CREATE TABLE execution_profiles (
  profile_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  provider_id TEXT NOT NULL REFERENCES execution_provider_descriptors(provider_id)
    ON DELETE RESTRICT,
  built_in INTEGER NOT NULL CHECK (built_in = 1),
  revision INTEGER NOT NULL CHECK (revision = 1)
) STRICT, WITHOUT ROWID;

CREATE TABLE execution_placement_policies (
  policy_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  is_node_default INTEGER NOT NULL CHECK (is_node_default IN (0, 1)),
  built_in INTEGER NOT NULL CHECK (built_in = 1),
  revision INTEGER NOT NULL CHECK (revision = 1)
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX execution_placement_policies_one_default
ON execution_placement_policies(is_node_default) WHERE is_node_default = 1;

CREATE TABLE execution_placement_policy_profiles (
  policy_id TEXT NOT NULL REFERENCES execution_placement_policies(policy_id)
    ON DELETE RESTRICT,
  profile_id TEXT NOT NULL REFERENCES execution_profiles(profile_id)
    ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 15),
  PRIMARY KEY (policy_id, profile_id),
  UNIQUE (policy_id, ordinal)
) STRICT, WITHOUT ROWID;

CREATE TABLE workspace_execution_bindings (
  workspace_id TEXT PRIMARY KEY NOT NULL REFERENCES workspaces(workspace_id)
    ON DELETE RESTRICT,
  profile_id TEXT REFERENCES execution_profiles(profile_id) ON DELETE RESTRICT,
  policy_id TEXT REFERENCES execution_placement_policies(policy_id)
    ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (profile_id IS NOT NULL AND policy_id IS NULL) OR
    (profile_id IS NULL AND policy_id IS NOT NULL)
  )
) STRICT, WITHOUT ROWID;

INSERT INTO execution_provider_descriptors(
  provider_id, provider_kind, deployment_mode, trust_class, binding_state,
  unavailable_reason, built_in, release_qualified, revision
) VALUES (
  'provider_local_host', 'local-host', 'agentless', 'trusted_host',
  'unavailable', 'local_provider_unbound', 1, 0, 1
);

INSERT INTO execution_profiles(
  profile_id, name, provider_id, built_in, revision
) VALUES (
  'execution_profile_local_host', 'Local host', 'provider_local_host', 1, 1
);

INSERT INTO execution_placement_policies(
  policy_id, name, is_node_default, built_in, revision
) VALUES (
  'placement_policy_local_default', 'Local default', 1, 1, 1
);

INSERT INTO execution_placement_policy_profiles(policy_id, profile_id, ordinal)
VALUES (
  'placement_policy_local_default', 'execution_profile_local_host', 0
);
`;
