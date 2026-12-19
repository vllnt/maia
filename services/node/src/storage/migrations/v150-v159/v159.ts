/**
 * The Node keeps the Sessions the journal leaves running, as of
 * `event_journal_meta.running_through`, so a webhook added after a prune
 * still learns of a Session whose start the prune deleted. Each prune batch
 * folds the lifecycle events it deletes into this set first, in the same
 * transaction. Pruning was never on before this version, so the journal
 * still holds every event, and an empty set at mark 0 is exact.
 */
export const migrationOneHundredFiftyNineSql = `
CREATE TABLE journal_running_sessions (
  session_id TEXT PRIMARY KEY CHECK (length(session_id) BETWEEN 1 AND 256)
) STRICT, WITHOUT ROWID;
ALTER TABLE event_journal_meta ADD COLUMN running_through INTEGER NOT NULL
  DEFAULT 0 CHECK (running_through >= 0);
`;
