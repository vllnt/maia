/**
 * A ship's or a merge's claim on its command (SHIP-PR): the confirmation
 * that holds it, its input without the preview's seal, and the target it
 * lands on. A confirmation writes it before the code host sees a write and
 * deletes it once the receipt holds the outcome or the attempt failed
 * before any write took effect. A row left behind marks an attempt whose
 * effect is unknown, which a retry reconciles. Receipts and events stay in
 * the command journal; a claim is neither.
 */
export const migrationOneHundredFiftyTwoSql = `
CREATE TABLE ship_claims (
  command_id TEXT PRIMARY KEY NOT NULL CHECK (length(command_id) BETWEEN 1 AND 128),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  method TEXT NOT NULL CHECK (method IN ('session.git.ship.confirm', 'pr.merge.confirm')),
  request_digest TEXT NOT NULL CHECK (length(request_digest) BETWEEN 1 AND 128),
  input_json TEXT NOT NULL CHECK (
    json_valid(input_json) AND length(CAST(input_json AS BLOB)) <= 131072
  ),
  target_json TEXT NOT NULL CHECK (
    json_valid(target_json) AND length(CAST(target_json AS BLOB)) <= 8192
  ),
  claimed_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;
`;
