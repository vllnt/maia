import type { BoardTaskSummary } from "@maiaos/sdk";

import type { Reply } from "../../../../testing/scripted-transport.js";
import type { HeldTask, HeldTasks } from "../held-tasks-view/index.js";

/** A lease that ends long after any test runs. */
export const LEASE_LATER = "2099-01-01T00:05:00.000Z";

/** A lease that ended before `READ_AT`. */
export const LEASE_ENDED = "2026-11-23T07:00:00.000Z";

/** The host's time of the read in the fixtures: 2026-11-23 08:00 UTC. */
export const READ_AT = Date.parse("2026-11-23T08:00:00.000Z");

/** The time each fixture task's creation and claim carry. */
const CLAIMED_AT = "2026-11-23T06:00:00.000Z";

/** A claimed task held by `holderSessionId`, with a lease that has not ended; `rest` changes any field. */
export const heldTask = (
  id: string,
  holderSessionId: string,
  rest: Partial<HeldTask> = {},
): HeldTask => ({
  claim: { leaseExpiresAt: LEASE_LATER },
  holderSessionId,
  id,
  state: "claimed",
  title: `Title of ${id}`,
  ...rest,
});

/** The held task as one item of `board.task.list`: a claimed board task whose claimant is its holding Session. */
export const boardTask = (task: HeldTask): BoardTaskSummary => {
  const claimant = {
    agent: "coder",
    kind: "session",
    sessionId: task.holderSessionId,
    via: { id: "person_owner", kind: "person" },
  } as const;
  const { leaseExpiresAt } = task.claim;
  return {
    claim:
      leaseExpiresAt === undefined
        ? { binding: "session", claimant, claimedAt: CLAIMED_AT }
        : { binding: "lease", claimant, claimedAt: CLAIMED_AT, leaseExpiresAt },
    ...taskFields(task),
  };
};

/** Everything but the claim of a fixture task. */
const taskFields = (task: HeldTask) => ({
  createdAt: CLAIMED_AT,
  id: task.id,
  labels: [],
  ownedBy: "board" as const,
  path: "dev",
  priority: "normal" as const,
  revision: "2",
  schemaVersion: "maia.board/v1" as const,
  state: task.state,
  title: task.title,
  updatedAt: CLAIMED_AT,
  workspaceId: "workspace_01",
});

/** The tasks of a read that answered `items`, grouped as the adapter groups them. */
export const tasksRead = (
  items: readonly HeldTask[],
  asOf = READ_AT,
): HeldTasks => ({
  status: "ready",
  value: {
    asOf,
    byHolder: Map.groupBy(items, ({ holderSessionId }) => holderSessionId),
  },
});

/** What the Node answers `board.task.list` by Project with: one page of `items`, and the cursor of the next page if any. */
export const heldTasksReply = (
  items: readonly object[],
  nextCursor?: string,
): Reply => ({
  result: {
    items,
    method: "board.task.list",
    ...(nextCursor === undefined ? {} : { nextCursor }),
  },
});

/** The reply of a read whose tasks the Project's Sessions hold. */
export const heldReply = (tasks: readonly HeldTask[], nextCursor?: string) =>
  heldTasksReply(tasks.map(boardTask), nextCursor);
