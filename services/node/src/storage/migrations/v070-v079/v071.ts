/**
 * The Node's identity in event envelopes and cursors. `event_journal_meta`
 * holds a random `node_id`, created once here for an existing journal. A
 * restored journal keeps it and gets a new epoch. No secret derives it, so
 * rotating the cursor key leaves the Node's identity alone, and a set ID
 * never changes.
 */
export const migrationSeventyOneSql = `
ALTER TABLE event_journal_meta ADD COLUMN node_id TEXT;
UPDATE event_journal_meta SET node_id = 'node_' || lower(hex(randomblob(16)));
CREATE TRIGGER event_journal_node_id_fixed
BEFORE UPDATE OF node_id ON event_journal_meta
WHEN old.node_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'the event journal node ID never changes');
END;
`;
