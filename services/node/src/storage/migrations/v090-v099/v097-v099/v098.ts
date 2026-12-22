import { MAX_BOARD_TASK_NEEDS } from "@maiaos/protocol";

/**
 * Board task dependencies and assignees (BRD-1c). `board_task_needs` holds
 * the tasks a board task waits on, in the order given, at most
 * `MAX_BOARD_TASK_NEEDS` of them: a task that needs another stays `waiting`
 * until every task it needs completed. Both ends are board task rows, so a Run
 * ledger thread, which has none, is never a prerequisite, and triggers on
 * insert and update keep both ends on one board. `assignee` names the one Agent whose Sessions may
 * claim the task: its Agent id (BRD-1n), which fits the agent-name shape.
 */
export const migrationNinetyEightSql = `
CREATE TABLE board_task_needs (
  task_id TEXT NOT NULL REFERENCES board_tasks(thread_id) ON DELETE RESTRICT,
  needed_task_id TEXT NOT NULL REFERENCES board_tasks(thread_id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND ${String(MAX_BOARD_TASK_NEEDS - 1)}),
  PRIMARY KEY (task_id, needed_task_id),
  UNIQUE (task_id, position),
  CHECK (task_id <> needed_task_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX board_task_needs_needed ON board_task_needs(needed_task_id);

CREATE TRIGGER board_task_needs_one_board BEFORE INSERT ON board_task_needs
WHEN (SELECT board_id FROM board_threads WHERE thread_id = NEW.task_id)
  IS NOT (SELECT board_id FROM board_threads WHERE thread_id = NEW.needed_task_id)
BEGIN
  SELECT RAISE(ABORT, 'a board task needs only tasks of its own board');
END;
CREATE TRIGGER board_task_needs_one_board_update BEFORE UPDATE ON board_task_needs
WHEN (SELECT board_id FROM board_threads WHERE thread_id = NEW.task_id)
  IS NOT (SELECT board_id FROM board_threads WHERE thread_id = NEW.needed_task_id)
BEGIN
  SELECT RAISE(ABORT, 'a board task needs only tasks of its own board');
END;

ALTER TABLE board_tasks ADD COLUMN assignee TEXT CHECK (assignee IS NULL OR (
  length(assignee) BETWEEN 1 AND 64
  AND assignee GLOB '[a-z0-9]*' AND assignee NOT GLOB '*[^a-z0-9._-]*'));
`;
