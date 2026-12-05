/**
 * A Session messages any Session of its own Project, beyond its own
 * Workspace (CHAT-FIX B4). `workspace_id` stays the Workspace that keeps the
 * message, the recipient's, as the protocol's `workspaceId` reads, and
 * `sender_workspace_id` names the sender's; each binds its Session's
 * mailbox, so a message never names a Session outside its Workspace. Every
 * row so far stayed in one Workspace and takes it for both. SQLite cannot
 * relax a foreign key, so this migration rebuilds `session_messages`; the
 * deliveries that reference it leave first and return with their rows,
 * indexes and triggers, as in migration 94.
 */
export const migrationOneHundredThirtySevenSql = `
CREATE TABLE session_deliveries_held AS SELECT * FROM session_deliveries;
DROP TABLE session_deliveries;

CREATE TABLE session_messages_v137 (
  message_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  sender_workspace_id TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  sender_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  recipient_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  recipient_mailbox_id TEXT NOT NULL,
  subject TEXT NOT NULL CHECK (
    instr(subject, char(0)) = 0 AND length(CAST(subject AS BLOB)) BETWEEN 1 AND 128
  ),
  body TEXT NOT NULL CHECK (
    instr(body, char(0)) = 0 AND length(CAST(body AS BLOB)) BETWEEN 1 AND 4096
  ),
  content_bytes INTEGER NOT NULL CHECK (content_bytes BETWEEN 2 AND 4224),
  content_digest TEXT NOT NULL CHECK (
    length(content_digest) = 64 AND content_digest NOT GLOB '*[^0-9a-f]*'
  ),
  created_at TEXT NOT NULL,
  CHECK (sender_session_id <> recipient_session_id),
  UNIQUE (message_id, recipient_mailbox_id),
  FOREIGN KEY (recipient_mailbox_id, workspace_id)
    REFERENCES session_mailboxes(mailbox_id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (sender_session_id, sender_workspace_id)
    REFERENCES session_mailboxes(session_id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (recipient_session_id, workspace_id)
    REFERENCES session_mailboxes(session_id, workspace_id) ON DELETE RESTRICT
) STRICT;

INSERT INTO session_messages_v137(message_id, workspace_id,
  sender_workspace_id, sender_session_id, recipient_session_id,
  recipient_mailbox_id, subject, body, content_bytes, content_digest,
  created_at)
SELECT message_id, workspace_id, workspace_id, sender_session_id,
  recipient_session_id, recipient_mailbox_id, subject, body, content_bytes,
  content_digest, created_at
FROM session_messages;
DROP TABLE session_messages;
ALTER TABLE session_messages_v137 RENAME TO session_messages;

CREATE TRIGGER session_messages_immutable_update
BEFORE UPDATE ON session_messages
BEGIN
  SELECT RAISE(ABORT, 'Session Messages are immutable');
END;
CREATE TRIGGER session_messages_immutable_delete
BEFORE DELETE ON session_messages
BEGIN
  SELECT RAISE(ABORT, 'Session Messages are retained');
END;
CREATE INDEX session_messages_recipient
  ON session_messages(recipient_session_id, created_at);
CREATE INDEX session_messages_sender_created
  ON session_messages(sender_session_id, created_at);

CREATE TABLE session_deliveries (
  delivery_id TEXT PRIMARY KEY NOT NULL,
  mailbox_id TEXT NOT NULL REFERENCES session_mailboxes(mailbox_id) ON DELETE RESTRICT,
  message_id TEXT UNIQUE NOT NULL,
  mailbox_sequence INTEGER NOT NULL CHECK (mailbox_sequence > 0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'acknowledged')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 65535),
  first_checked_at TEXT,
  last_checked_at TEXT,
  acknowledging_session_id TEXT REFERENCES sessions(session_id) ON DELETE RESTRICT,
  acknowledging_actor_id TEXT,
  acknowledged_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (mailbox_id, mailbox_sequence),
  FOREIGN KEY (message_id, mailbox_id)
    REFERENCES session_messages(message_id, recipient_mailbox_id) ON DELETE RESTRICT,
  FOREIGN KEY (acknowledging_session_id, mailbox_id)
    REFERENCES session_mailboxes(session_id, mailbox_id) ON DELETE RESTRICT,
  CHECK ((state = 'pending' AND acknowledging_session_id IS NULL AND acknowledging_actor_id IS NULL AND acknowledged_at IS NULL) OR (state = 'acknowledged' AND acknowledging_session_id IS NOT NULL AND acknowledging_actor_id IS NOT NULL AND acknowledged_at IS NOT NULL))
) STRICT;
INSERT INTO session_deliveries SELECT * FROM session_deliveries_held;
DROP TABLE session_deliveries_held;

CREATE TRIGGER session_deliveries_acknowledged_immutable
BEFORE UPDATE ON session_deliveries
WHEN OLD.state = 'acknowledged'
BEGIN
  SELECT RAISE(ABORT, 'Acknowledged Session Deliveries are immutable');
END;
CREATE TRIGGER session_deliveries_identity_immutable
BEFORE UPDATE ON session_deliveries
WHEN NEW.delivery_id <> OLD.delivery_id
  OR NEW.mailbox_id <> OLD.mailbox_id
  OR NEW.message_id <> OLD.message_id
  OR NEW.mailbox_sequence <> OLD.mailbox_sequence
  OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'Session Delivery identity is immutable');
END;
CREATE TRIGGER session_deliveries_retained
BEFORE DELETE ON session_deliveries
BEGIN
  SELECT RAISE(ABORT, 'Session Deliveries are retained');
END;
CREATE INDEX session_deliveries_pending_fifo
  ON session_deliveries(mailbox_id, state, mailbox_sequence);
`;
