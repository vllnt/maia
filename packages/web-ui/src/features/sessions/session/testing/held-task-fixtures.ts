import type { Reply } from "../../../../testing/scripted-transport.js";
import type { HeldTask, HeldTasks } from "../held-tasks.js";

/** A lease that ends long after any test runs. */
export const LEASE_LATER = "2099-01-01T00:05:00.000Z";

/** A lease that ended before `READ_AT`. */
export const LEASE_ENDED = "2026-11-23T07:00:00.000Z";

/** The host's time of the read in the fixtures: 2026-11-23 08:00 UTC. */
export const READ_AT = Date.parse("2026-11-23T08:00:00.000Z");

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

/** What the Node answers `board.tasks.list` with. */
export const heldTasksReply = (items: readonly object[]): Reply => ({
  result: { items, method: "board.tasks.list" },
});
