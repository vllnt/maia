/**
 * Previews of `maia setup`: one row per issued proof, holding the proof's
 * digest (never the proof), the actor, command id and input digest a
 * confirmation must repeat, when a confirmation claimed it, and the result
 * once confirmed, so the same confirmation replays it and two confirmations
 * never run the same plan.
 */
export const migrationFiftyThreeSql = `
CREATE TABLE connection_setup_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL CHECK (
    length(proof_digest) = 64 AND proof_digest NOT GLOB '*[^a-f0-9]*'
  ),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 128),
  input_digest TEXT NOT NULL CHECK (
    length(input_digest) = 71 AND input_digest GLOB 'sha256:*'
  ),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK (expires_at > issued_at),
  claimed_at TEXT,
  result_json TEXT CHECK (
    result_json IS NULL OR (claimed_at IS NOT NULL AND json_valid(result_json))
  )
) STRICT;
CREATE INDEX connection_setup_previews_expiry
  ON connection_setup_previews(expires_at);
`;
