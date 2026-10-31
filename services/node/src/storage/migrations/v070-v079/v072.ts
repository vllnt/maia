/**
 * A receipt keeps the revision of its event as a column, so a
 * lookup never reads the event row and retention may prune that row. An
 * existing receipt takes the revision its event had. A receipt with no event
 * row keeps 0, the value a receipt holds before its event exists.
 */
export const migrationSeventyTwoSql = `
ALTER TABLE command_receipts
ADD COLUMN aggregate_revision INTEGER NOT NULL DEFAULT 0
CHECK (aggregate_revision >= 0);
UPDATE command_receipts SET aggregate_revision = COALESCE(
  (SELECT aggregate_sequence FROM domain_events
   WHERE global_sequence = command_receipts.event_cursor), 0);
`;
