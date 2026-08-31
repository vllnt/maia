export const migrationTenSql = `
CREATE INDEX command_receipts_recent
ON command_receipts (created_at, command_id);

CREATE INDEX command_receipts_actor_recent
ON command_receipts (actor_id, created_at, command_id);

CREATE INDEX command_receipts_method_recent
ON command_receipts (method, created_at, command_id);

CREATE INDEX command_receipts_actor_method_recent
ON command_receipts (actor_id, method, created_at, command_id);
`;
