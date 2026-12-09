/**
 * A person's decision on a bot's proposal keeps the reason they gave for a
 * denial and the command ID of their `inbox.respond`, so the proposal reads
 * the reason and its command ID leads the bot to that decision's receipt.
 * The decision writes both once; older decisions keep neither.
 */
export const migrationOneHundredFiftyOneSql = `
ALTER TABLE inbox_confirmations ADD COLUMN decision_reason TEXT
  CHECK (decision_reason IS NULL OR (status = 'denied' AND
    length(CAST(decision_reason AS BLOB)) BETWEEN 1 AND 1024));
ALTER TABLE inbox_confirmations ADD COLUMN decision_command_id TEXT
  CHECK (decision_command_id IS NULL OR (status <> 'pending' AND
    length(decision_command_id) BETWEEN 1 AND 128));
`;
