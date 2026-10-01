/**
 * Advisory leases. One row holds one key of one lease: `kind` names what is
 * leased (`port` today, the key being the port number as text), and the rows
 * of a lease share its id, owner, purpose, state and revision. An active key
 * is unique per kind, so two active leases never hold the same port, and an
 * ended lease frees its keys with the same update that ends it. `node_epoch`
 * is the instance id of the Node that granted the lease.
 */
export const migrationFortyThreeSql = `
CREATE TABLE leases (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK (sequence > 0),
  lease_id TEXT NOT NULL CHECK (length(lease_id) BETWEEN 1 AND 128),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 7),
  kind TEXT NOT NULL CHECK (kind IN ('port')),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  command_id TEXT NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('principal', 'session')),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 128),
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 64),
  state TEXT NOT NULL CHECK (state IN ('active', 'expired', 'released')),
  end_reason TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  granted_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK (expires_at > granted_at),
  updated_at TEXT NOT NULL CHECK (updated_at >= granted_at),
  node_epoch TEXT NOT NULL CHECK (length(node_epoch) BETWEEN 1 AND 128),
  UNIQUE (lease_id, position),
  CHECK (
    kind <> 'port' OR (
      key GLOB '[1-9]*' AND key NOT GLOB '*[^0-9]*' AND length(key) <= 5 AND
      CAST(key AS INTEGER) BETWEEN 1024 AND 65535
    )
  ),
  CHECK (
    (state = 'active' AND end_reason IS NULL) OR
    (state = 'expired' AND end_reason = 'ttl_expired') OR
    (state = 'released' AND end_reason IN (
      'owner_missing', 'owner_released', 'session_ended'
    ))
  )
) STRICT;
CREATE UNIQUE INDEX leases_active_key ON leases(kind, key)
  WHERE state = 'active';
CREATE INDEX leases_active_owner ON leases(owner_kind, owner_id)
  WHERE state = 'active';
CREATE INDEX leases_active_expiry ON leases(expires_at)
  WHERE state = 'active';

CREATE TRIGGER leases_identity_immutable
BEFORE UPDATE OF sequence, lease_id, position, kind, key, command_id,
  owner_kind, owner_id, purpose, granted_at, node_epoch ON leases
BEGIN SELECT RAISE(ABORT, 'lease identity is immutable'); END;
CREATE TRIGGER leases_revision_advances BEFORE UPDATE ON leases
WHEN NEW.revision <> OLD.revision + 1 OR NEW.updated_at < OLD.updated_at
BEGIN SELECT RAISE(ABORT, 'lease revision must advance by one'); END;
CREATE TRIGGER leases_end_is_final BEFORE UPDATE OF state ON leases
WHEN OLD.state <> 'active' AND NEW.state <> OLD.state
BEGIN SELECT RAISE(ABORT, 'an ended lease stays ended'); END;
CREATE TRIGGER leases_retained BEFORE DELETE ON leases
BEGIN SELECT RAISE(ABORT, 'leases are ended, never deleted'); END;
`;
