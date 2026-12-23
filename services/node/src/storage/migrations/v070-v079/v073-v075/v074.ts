/**
 * Journal counters and a watermark that survives a prune. `event_journal_meta`
 * gains `row_count` and `payload_bytes` (UTF-8 bytes of the stored JSON), kept
 * equal to a recount of `domain_events` by two triggers, so the counters stay
 * atomic with every insert and delete, in or out of an explicit transaction.
 * The delete trigger also raises `last_event_id` to the removed row's ID, so
 * the ID generator never reissues a lower ID after a prune. The back-fill is
 * one counting statement.
 */
export const journalCountDeleteTrigger = "domain_events_count_delete";

export const migrationSeventyFourSql = `
ALTER TABLE event_journal_meta ADD COLUMN row_count INTEGER NOT NULL DEFAULT 0
CHECK (row_count >= 0);
ALTER TABLE event_journal_meta ADD COLUMN payload_bytes INTEGER NOT NULL DEFAULT 0
CHECK (payload_bytes >= 0);

UPDATE event_journal_meta SET
  row_count = (SELECT count(*) FROM domain_events),
  payload_bytes = (
    SELECT coalesce(sum(length(CAST(payload_json AS BLOB))), 0) FROM domain_events
  );

CREATE TRIGGER domain_events_count_insert
AFTER INSERT ON domain_events
BEGIN
  UPDATE event_journal_meta SET
    row_count = row_count + 1,
    payload_bytes = payload_bytes + length(CAST(new.payload_json AS BLOB));
END;

CREATE TRIGGER ${journalCountDeleteTrigger}
AFTER DELETE ON domain_events
BEGIN
  UPDATE event_journal_meta SET
    row_count = row_count - 1,
    payload_bytes = payload_bytes - length(CAST(old.payload_json AS BLOB)),
    last_event_id = max(coalesce(last_event_id, old.event_id), old.event_id);
END;
`;
