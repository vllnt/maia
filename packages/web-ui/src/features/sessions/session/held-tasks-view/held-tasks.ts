import type { BoardTaskSummary, LocalNodeClient } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { type Fault, readOnce } from "../../../../host/index.js";
import type { Loaded } from "../../../../records/index.js";

/** The most tasks one page of `board.task.list` holds: the page size the Node serves. */
export const TASKS_PAGE_SIZE = 100;

/** A board task a Session holds: its id, title and state, the Session that claimed it and when that claim's lease ends; a claim with no lease holds until its Session ends. */
export type HeldTask = {
  readonly claim: { readonly leaseExpiresAt?: string };
  readonly holderSessionId: string;
  readonly id: string;
  readonly state: BoardTaskSummary["state"];
  readonly title: string;
};

/** The held tasks of one Project as of one read: by holding Session, and the host's clock when the Node answered. */
export type HeldTaskBoard = {
  /** The host's time of the read, in milliseconds since the epoch: a lease that ends at or before it has expired. */
  readonly asOf: number;
  readonly byHolder: ReadonlyMap<string, readonly HeldTask[]>;
};

/** The held tasks of a Project as a screen shows them: the latest read, or why there is none. */
export type HeldTasks = Exclude<
  Loaded<HeldTaskBoard>,
  { readonly status: "loading" }
>;

/** The tasks one Session holds, 0..N, or why the read gave none. */
export type SessionTasks =
  | {
      readonly asOf: number;
      readonly items: readonly HeldTask[];
      readonly status: "ready";
    }
  | { readonly status: Fault };

const boardOf = (items: readonly HeldTask[], asOf: number): HeldTasks => ({
  status: "ready",
  value: {
    asOf,
    byHolder: Map.groupBy(items, ({ holderSessionId }) => holderSessionId),
  },
});

/**
 * The task as a held task, or none. A list by Project holds the tasks a
 * Session of the Project claimed and no other, and the SDK refuses an answer
 * with any other, so every item names its Session.
 */
const heldOf = ({ claim, id, state, title }: BoardTaskSummary): HeldTask[] =>
  claim?.claimant.kind === "session" && claim.claimant.sessionId !== undefined
    ? [
        {
          claim:
            claim.leaseExpiresAt === undefined
              ? {}
              : { leaseExpiresAt: claim.leaseExpiresAt },
          holderSessionId: claim.claimant.sessionId,
          id,
          state,
          title,
        },
      ]
    : [];

/** The tasks read so far, and the cursor of the next page to read. */
type Progress = {
  readonly afterCursor?: string;
  readonly read: readonly HeldTask[];
};

/** Every page of the tasks the Project's Sessions hold, in the Node's order. */
const readPages = (
  client: LocalNodeClient,
  projectId: string,
  { afterCursor, read }: Progress,
): Effect.Effect<readonly HeldTask[], Fault> =>
  readOnce((options) =>
    client.listBoardTasks(
      {
        ...(afterCursor === undefined ? {} : { afterCursor }),
        limit: TASKS_PAGE_SIZE,
        projectId,
      },
      options,
    ),
  ).pipe(
    Effect.flatMap(({ items, nextCursor }) => {
      const held = [...read, ...items.flatMap(heldOf)];
      return nextCursor === undefined
        ? Effect.succeed(held)
        : readPages(client, projectId, { afterCursor: nextCursor, read: held });
    }),
  );

/**
 * One read of the tasks the Project's Sessions hold (`board.task.list` by
 * `projectId`). It never fails: a Node that lacks the method, refuses it or
 * does not answer gives the fault, so a task read cannot blank what its
 * caller shows.
 */
export const readHeldTasks = (
  client: LocalNodeClient,
  projectId: string,
): Effect.Effect<HeldTasks> =>
  readPages(client, projectId, { read: [] }).pipe(
    Effect.matchEffect({
      onFailure: (status): Effect.Effect<HeldTasks> =>
        Effect.succeed({ status }),
      onSuccess: (items) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((asOf) => boardOf(items, asOf)),
        ),
    }),
  );

/** The tasks a Session holds in a read: none for a Session no task names, or the fault of the read. */
export const heldBy = (tasks: HeldTasks, sessionId: string): SessionTasks =>
  tasks.status === "ready"
    ? {
        asOf: tasks.value.asOf,
        items: tasks.value.byHolder.get(sessionId) ?? [],
        status: "ready",
      }
    : { status: tasks.status };

/** Whether the task's claim lease ended at or before `asOf`, by the host's clock; a claim with no lease never expires. */
export const leaseExpired = (task: HeldTask, asOf: number): boolean =>
  task.claim.leaseExpiresAt !== undefined &&
  Date.parse(task.claim.leaseExpiresAt) <= asOf;
