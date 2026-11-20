import {
  MAX_BOARD_LABELS,
  MAX_BOARD_LINKS,
  MAX_BOARD_MESSAGE_BYTES,
  MAX_BOARD_PATH_LENGTH,
} from "@maiaos/protocol";

/**
 * The agent work board (BRD-1a, D-243) extends the Run ledger: every Run
 * ledger task is also a board thread whose root message holds the task's text,
 * in the path `runs` of its Workspace's board. The thread and the root message
 * share the task's identifier, and nothing moves out of the ledger tables, so
 * the ledger's reads stay as they were. The backfill and the trigger do the
 * same work, for the tasks that exist and for each one created after. The
 * ceilings are the protocol's; the effective limits sit below them and the
 * code that posts checks them. A migrated message has no author: the ledger
 * never recorded who created a task.
 */
export const migrationEightySevenSql = `
CREATE TABLE boards (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id TEXT UNIQUE NOT NULL CHECK (length(board_id) BETWEEN 1 AND 128),
  workspace_id TEXT UNIQUE NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE board_threads (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT UNIQUE NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 128),
  board_id TEXT NOT NULL REFERENCES boards(board_id) ON DELETE RESTRICT,
  path TEXT NOT NULL CHECK (
    length(path) BETWEEN 1 AND ${String(MAX_BOARD_PATH_LENGTH)}
    AND path NOT GLOB '*[^a-z0-9/-]*'
    AND path NOT GLOB '/*' AND path NOT GLOB '*/' AND path NOT GLOB '*//*'
  ),
  ledger_task_id TEXT UNIQUE REFERENCES run_ledger_tasks(task_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK (ledger_task_id IS NULL OR ledger_task_id = thread_id)
) STRICT;
CREATE INDEX board_threads_board_path ON board_threads(board_id, path, sequence);

CREATE TABLE board_messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT UNIQUE NOT NULL CHECK (length(message_id) BETWEEN 1 AND 128),
  thread_id TEXT NOT NULL REFERENCES board_threads(thread_id) ON DELETE RESTRICT,
  author TEXT CHECK (
    author IS NULL OR (json_valid(author) AND json_type(author) = 'object')
  ),
  body TEXT NOT NULL CHECK (
    length(CAST(body AS BLOB)) BETWEEN 1 AND ${String(MAX_BOARD_MESSAGE_BYTES)}
  ),
  labels TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(labels) AND json_type(labels) = 'array'
    AND json_array_length(labels) <= ${String(MAX_BOARD_LABELS)}
  ),
  links TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(links) AND json_type(links) = 'array'
    AND json_array_length(links) <= ${String(MAX_BOARD_LINKS)}
  ),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX board_messages_thread ON board_messages(thread_id, sequence);

INSERT INTO boards(board_id, workspace_id, created_at)
SELECT 'board_' || lower(hex(randomblob(16))), workspace_id, min(created_at)
FROM run_ledgers GROUP BY workspace_id;
INSERT INTO board_threads(thread_id, board_id, path, ledger_task_id, created_at)
SELECT t.task_id, b.board_id, 'runs', t.task_id, t.created_at
FROM run_ledger_tasks t
JOIN run_ledgers r ON r.run_id = t.run_id
JOIN boards b ON b.workspace_id = r.workspace_id
ORDER BY t.sequence;
INSERT INTO board_messages(message_id, thread_id, body, created_at)
SELECT task_id, task_id, objective, created_at FROM run_ledger_tasks ORDER BY sequence;

CREATE TRIGGER run_ledger_tasks_board_thread AFTER INSERT ON run_ledger_tasks
BEGIN
  INSERT INTO boards(board_id, workspace_id, created_at)
  SELECT 'board_' || lower(hex(randomblob(16))), r.workspace_id, NEW.created_at
  FROM run_ledgers r
  WHERE r.run_id = NEW.run_id
    AND NOT EXISTS (SELECT 1 FROM boards b WHERE b.workspace_id = r.workspace_id);
  INSERT INTO board_threads(thread_id, board_id, path, ledger_task_id, created_at)
  SELECT NEW.task_id, b.board_id, 'runs', NEW.task_id, NEW.created_at
  FROM run_ledgers r JOIN boards b ON b.workspace_id = r.workspace_id
  WHERE r.run_id = NEW.run_id;
  INSERT INTO board_messages(message_id, thread_id, body, created_at)
  VALUES (NEW.task_id, NEW.task_id, NEW.objective, NEW.created_at);
END;
`;
