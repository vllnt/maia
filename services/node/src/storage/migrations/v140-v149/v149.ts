/**
 * Ship and merge claims. A person's confirmation writes its row before the
 * code host sees a write, and the transaction that journals its receipt
 * deletes the row. A second confirmation of the same command finds the
 * claim, and a row left behind names a ship or merge whose end the Node
 * never learned: a retry finishes it against the target the row holds.
 */
export const migrationOneHundredFortyNineSql = `
CREATE TABLE ship_claims (
  command_id TEXT PRIMARY KEY CHECK (length(command_id) > 0),
  actor_id TEXT NOT NULL CHECK (length(actor_id) > 0),
  method TEXT NOT NULL
    CHECK (method IN ('pr.merge.confirm', 'session.git.ship.confirm')),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  target_json TEXT NOT NULL
    CHECK (json_valid(target_json) AND length(target_json) <= 2048),
  claimed_at TEXT NOT NULL
) STRICT;
`;
