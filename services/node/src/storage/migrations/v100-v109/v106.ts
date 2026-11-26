/**
 * Bot confirmation routing (B4, D-180). A change a bot proposes waits as a
 * `confirmation` inbox item for the person who added the bot, and
 * `inbox_confirmations` holds what that person reads and confirms: the exact
 * operation and normalized input, the input's digest, the bot, the revision
 * and targets the input names, the expiry and the digest that binds them.
 * A principal that is not a bot decides a proposal once, and nothing
 * deletes it. `command_receipts.proposed_by` names the bot on the receipts a
 * person's decision makes, so one receipt names both principals. No foreign
 * key ties the table to `inbox_items`, so a later rebuild of that table, as
 * v102 did, keeps every proposal.
 */
export const migrationOneHundredSixSql = `
CREATE TABLE inbox_confirmations (
  item_id TEXT PRIMARY KEY CHECK (item_id GLOB 'inbox_[0-9a-f]*' AND length(item_id) = 38),
  bot_principal_id TEXT NOT NULL CHECK (length(bot_principal_id) BETWEEN 1 AND 128),
  operation TEXT NOT NULL CHECK (length(operation) BETWEEN 1 AND 128),
  input_json TEXT NOT NULL CHECK (json_valid(input_json) AND json_type(input_json) = 'object'),
  input_digest TEXT NOT NULL CHECK (length(input_digest) = 64 AND input_digest NOT GLOB '*[^0-9a-f]*'),
  expected_revision TEXT,
  targets_json TEXT NOT NULL CHECK (json_valid(targets_json) AND json_type(targets_json) = 'array'),
  request_digest TEXT NOT NULL UNIQUE CHECK (request_digest GLOB 'sha256:*' AND length(request_digest) = 71),
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'denied')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK (expires_at > created_at),
  resolved_by TEXT,
  resolved_at TEXT,
  executed_command_id TEXT,
  CHECK ((status = 'pending') = (resolved_by IS NULL)),
  CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CHECK (resolved_by IS NULL OR resolved_by <> bot_principal_id),
  CHECK (executed_command_id IS NULL OR status = 'confirmed')
) STRICT;
CREATE INDEX inbox_confirmations_by_bot ON inbox_confirmations(bot_principal_id, created_at DESC);
CREATE TRIGGER inbox_confirmations_decided_once BEFORE UPDATE ON inbox_confirmations
WHEN NOT (
  OLD.status = 'pending' AND NEW.status IN ('confirmed', 'denied')
  AND NEW.item_id = OLD.item_id AND NEW.bot_principal_id = OLD.bot_principal_id
  AND NEW.operation = OLD.operation AND NEW.input_json = OLD.input_json
  AND NEW.input_digest = OLD.input_digest
  AND NEW.expected_revision IS OLD.expected_revision
  AND NEW.targets_json = OLD.targets_json
  AND NEW.request_digest = OLD.request_digest
  AND NEW.created_at = OLD.created_at AND NEW.expires_at = OLD.expires_at
)
BEGIN SELECT RAISE(ABORT, 'A bot proposal is decided once and otherwise never changes'); END;
CREATE TRIGGER inbox_confirmations_never_by_bot BEFORE UPDATE ON inbox_confirmations
WHEN NEW.resolved_by IN (SELECT principal_id FROM node_principals)
BEGIN SELECT RAISE(ABORT, 'A bot never decides a proposal'); END;
CREATE TRIGGER inbox_confirmations_never_deleted BEFORE DELETE ON inbox_confirmations
BEGIN SELECT RAISE(ABORT, 'Bot proposals are evidence, never deleted'); END;
ALTER TABLE command_receipts ADD COLUMN proposed_by TEXT;
`;
