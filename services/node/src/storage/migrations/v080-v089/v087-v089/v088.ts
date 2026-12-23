/**
 * Paired clients: one row per pairing, from the one-time code a person asked
 * for to the credential a client redeemed with it. A row holds the digests of
 * the code and of the credential, never the values. `pending` is a code not yet
 * redeemed, `active` a redeemed pairing whose credential resolves, `revoked`
 * the end of either. An expired code or credential keeps its stored state and
 * shows as expired by its expiry time, so no timer rewrites a row.
 */
export const migrationEightyEightSql = `
CREATE TABLE node_pairings (
  pairing_id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('operator', 'reader')),
  state TEXT NOT NULL CHECK (state IN ('active', 'pending', 'revoked')),
  code_digest TEXT NOT NULL UNIQUE,
  code_expires_at TEXT NOT NULL,
  client_id TEXT,
  credential_digest TEXT UNIQUE,
  credential_expires_at TEXT,
  created_at TEXT NOT NULL,
  redeemed_at TEXT,
  revoked_at TEXT,
  CHECK (
    (credential_digest IS NULL) = (client_id IS NULL)
    AND (credential_digest IS NULL) = (credential_expires_at IS NULL)
    AND (credential_digest IS NULL) = (redeemed_at IS NULL)
  ),
  CHECK ((state = 'revoked') = (revoked_at IS NOT NULL)),
  CHECK (state <> 'active' OR credential_digest IS NOT NULL)
) STRICT;
CREATE INDEX node_pairings_by_creation ON node_pairings(created_at DESC, pairing_id);
`;
