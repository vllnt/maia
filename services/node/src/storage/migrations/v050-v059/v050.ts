/**
 * The durable lane of the live Session item stream (S12b). One row per
 * durable record (`turn.started`, `item.started`, `item.completed`,
 * `turn.completed`) under the Session's owner sequence; deltas stay in the
 * live lane. Rows are immutable evidence for a later context rebuild.
 */
export const migrationFiftySql = `
CREATE TABLE session_stream_records (
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 128),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  record_type TEXT NOT NULL CHECK (
    record_type IN ('turn.started', 'turn.completed', 'item.started', 'item.completed')
  ),
  turn_id TEXT NOT NULL CHECK (length(turn_id) BETWEEN 1 AND 128),
  item_id TEXT CHECK (item_id IS NULL OR length(item_id) BETWEEN 1 AND 128),
  epoch TEXT NOT NULL CHECK (length(epoch) BETWEEN 1 AND 128),
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (session_id, sequence),
  CHECK ((item_id IS NULL) = (record_type IN ('turn.started', 'turn.completed')))
) STRICT, WITHOUT ROWID;
CREATE INDEX session_stream_records_turns
  ON session_stream_records(record_type, session_id, turn_id);
CREATE INDEX session_stream_records_items
  ON session_stream_records(session_id, item_id) WHERE item_id IS NOT NULL;
CREATE TRIGGER session_stream_records_immutable
BEFORE UPDATE ON session_stream_records
BEGIN SELECT RAISE(ABORT, 'Session stream records are immutable'); END;
`;
