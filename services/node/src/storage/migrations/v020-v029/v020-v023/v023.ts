export const migrationTwentyThreeSql = `
CREATE TABLE provider_credential_leases (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  lease_id TEXT UNIQUE NOT NULL,
  operation_id TEXT UNIQUE NOT NULL,
  operation_digest TEXT NOT NULL,
  owner_kind TEXT NOT NULL CHECK (owner_kind = 'pi-managed-session'),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  pool_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  model TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'released', 'expired')),
  reason TEXT CHECK (
    (state = 'active' AND reason IS NULL) OR
    (state = 'released' AND reason = 'owner_released') OR
    (state = 'expired' AND reason = 'ttl_expired')
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  fencing_epoch INTEGER NOT NULL CHECK (fencing_epoch >= 1),
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (length(lease_id) BETWEEN 1 AND 128),
  CHECK (length(operation_id) BETWEEN 1 AND 128),
  CHECK (length(operation_digest) = 71),
  CHECK (substr(operation_digest, 1, 7) = 'sha256:'),
  CHECK (substr(operation_digest, 8) NOT GLOB '*[^0-9a-f]*'),
  CHECK (length(session_id) BETWEEN 1 AND 128),
  CHECK (length(pool_id) BETWEEN 1 AND 128),
  CHECK (length(provider_id) BETWEEN 1 AND 128),
  CHECK (length(credential_id) BETWEEN 1 AND 128),
  CHECK (length(model) BETWEEN 1 AND 256)
) STRICT;

CREATE TABLE provider_credential_lease_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('acquire', 'release')),
  operation_digest TEXT NOT NULL,
  lease_id TEXT NOT NULL REFERENCES provider_credential_leases(lease_id)
    ON DELETE RESTRICT,
  recorded_at TEXT NOT NULL,
  CHECK (length(operation_id) BETWEEN 1 AND 128),
  CHECK (length(operation_digest) = 71),
  CHECK (substr(operation_digest, 1, 7) = 'sha256:'),
  CHECK (substr(operation_digest, 8) NOT GLOB '*[^0-9a-f]*')
) STRICT, WITHOUT ROWID;

CREATE INDEX provider_credential_lease_operations_lease
ON provider_credential_lease_operations(lease_id, method);

CREATE UNIQUE INDEX provider_credential_leases_active_credential
ON provider_credential_leases(pool_id, provider_id, credential_id, model)
WHERE state = 'active';

CREATE UNIQUE INDEX provider_credential_leases_active_session
ON provider_credential_leases(session_id)
WHERE state = 'active';

CREATE INDEX provider_credential_leases_active_pool_expiry
ON provider_credential_leases(pool_id, state, expires_at);
`;
