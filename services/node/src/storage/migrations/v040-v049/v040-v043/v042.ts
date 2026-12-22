/**
 * Account usage. Node keeps its latest observation of each vendor account
 * beside the record; writing one leaves the record's revision unchanged.
 */
export const migrationFortyTwoSql = `
CREATE TABLE connection_usage (
  connection_id TEXT PRIMARY KEY REFERENCES connections(connection_id)
    ON DELETE RESTRICT,
  checked_at TEXT NOT NULL,
  usage_json TEXT NOT NULL CHECK (length(usage_json) BETWEEN 2 AND 16384)
) STRICT;
`;
