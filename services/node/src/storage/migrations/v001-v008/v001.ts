export const migrationOneSql = `
CREATE TABLE command_receipts (
  command_id TEXT PRIMARY KEY NOT NULL,
  receipt_id TEXT UNIQUE NOT NULL,
  method TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  event_cursor INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE aggregate_revisions (
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  PRIMARY KEY (aggregate_type, aggregate_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE domain_events (
  global_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_sequence INTEGER NOT NULL CHECK (aggregate_sequence > 0),
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  recorded_at TEXT NOT NULL,
  command_id TEXT NOT NULL REFERENCES command_receipts(command_id),
  UNIQUE (aggregate_type, aggregate_id, aggregate_sequence)
) STRICT;

CREATE INDEX domain_events_aggregate_sequence
ON domain_events (aggregate_type, aggregate_id, aggregate_sequence);
`;
