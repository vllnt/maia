/**
 * Typed failures a board client can branch on. `claim_lost`: the lease ran
 * out, the claimant's Session ended or another claim took the task, so the
 * settle changed nothing. `board_revision_conflict`: the task moved past the
 * revision the request named. `board_state_conflict`: the task is in a state
 * the change does not start from. `board_no_ready_task`: nothing under the
 * path is ready. `board_ledger_owned`: `run.ledger.*` owns a Run ledger
 * task's changes, and a board task cannot wait on one.
 * `board_plan_invalid`: a plan's keys or needs do not form a graph, or a
 * need names no key of the plan and no task on the board; nothing was
 * created. `board_task_assigned`: the task waits for another Agent or a
 * person, or every task a ready claim found waits for one.
 * `board_needs_invalid`: a create, promote or needs change would make a
 * cycle or pass a bound of the board graph check; nothing changed.
 */
export const BOARD_ERROR_CODES = [
  "board_limit_exceeded",
  "board_ledger_owned",
  "board_needs_invalid",
  "board_no_ready_task",
  "board_plan_invalid",
  "board_revision_conflict",
  "board_state_conflict",
  "board_task_assigned",
  "claim_lost",
] as const;
export type BoardErrorCode = (typeof BOARD_ERROR_CODES)[number];
