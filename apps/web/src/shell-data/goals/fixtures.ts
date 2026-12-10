import type {
  BoardActor,
  BoardClaim,
  BoardMessage,
  BoardTaskSummary,
} from "@maiaos/sdk";

/**
 * TEST DATA. Board records as the Node answers `board.task.list` and
 * `board.task.show`, with the fields a test sets on top.
 */

export const FIXTURE_AT = "2026-11-23T08:00:00.000Z";

/** A board task as `board.task.list` answers it: a ready task under `goals`. */
export const boardTaskOf = (
  fields: Partial<BoardTaskSummary> = {},
): BoardTaskSummary => ({
  author: { id: "actor_operator", kind: "person" },
  createdAt: FIXTURE_AT,
  id: "task_one",
  labels: [],
  ownedBy: "board",
  path: "goals",
  priority: "normal",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  title: "Ship the release notes",
  updatedAt: FIXTURE_AT,
  workspaceId: "workspace_one",
  ...fields,
});

/** A claim as the board records it, by `claimant`, for five minutes from the fixture time. */
export const claimOf = (claimant: BoardActor): BoardClaim => ({
  binding: "lease",
  claimant,
  claimedAt: FIXTURE_AT,
  leaseExpiresAt: "2026-11-23T08:05:00.000Z",
});

/** A message of a task's thread as `board.task.show` answers it. */
export const boardMessageOf = (
  fields: Partial<BoardMessage> = {},
): BoardMessage => ({
  author: { id: "actor_operator", kind: "person" },
  createdAt: FIXTURE_AT,
  id: "task_one",
  labels: [],
  links: [],
  schemaVersion: "maia.board/v1",
  text: "Ship the release notes",
  threadId: "task_one",
  ...fields,
});
