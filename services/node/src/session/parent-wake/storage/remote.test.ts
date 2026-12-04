import type { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database.js";
import { makeReadySession } from "../../../testing/ready-session.js";

import {
  assignChildWakeBatches,
  listPendingChildWakes,
  listRemoteChildWatches,
  recordRemoteChildRead,
} from "./index.js";

const AT = "2026-08-10T08:00:10.000Z";

/** Links `child`, held by Node `node`, to `parent` here, as `session spawn --to-node` does. */
const linkRemote = (
  database: DatabaseSync,
  input: {
    readonly child: string;
    readonly node: string;
    readonly parent: string;
    readonly state?: "linked" | "orphaned";
  },
) =>
  database
    .prepare(
      `INSERT INTO session_remote_children(child_session_id, parent_session_id,
        node, state, linked_at, orphaned_at, updated_at)
        VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?)`,
    )
    .run(
      input.child,
      input.parent,
      input.node,
      input.state ?? "linked",
      AT,
      input.state === "orphaned" ? AT : "",
      AT,
    );

const family = (optIn: boolean) => {
  const database = makeSessionTestDatabase();
  const parent = makeReadySession(database, "", { wakeOnChildSettle: optIn });
  linkRemote(database, { child: "session_remote", node: "node-b", parent });
  return { database, parent };
};

describe("wakes of children on other Nodes", () => {
  it("watches a linked child of an opted-in parent, and no other", () => {
    const { database, parent } = family(true);
    linkRemote(database, {
      child: "session_orphan",
      node: "node-b",
      parent,
      state: "orphaned",
    });
    expect(listRemoteChildWatches(database)).toEqual([
      {
        childSessionId: "session_remote",
        cursor: "0",
        node: "node-b",
        parentSessionId: parent,
      },
    ]);
    expect(listRemoteChildWatches(family(false).database)).toEqual([]);
  });

  it("records a read's wakes as the parent's, names the child's Node, and moves the cursor forward only", () => {
    const { database, parent } = family(true);
    const [watch] = listRemoteChildWatches(database);
    if (watch === undefined) throw new Error("The child must be watched.");
    recordRemoteChildRead(database, {
      cursor: "7",
      events: [
        {
          childDetail: "CHILD-DONE",
          childTurnId: "turn_remote",
          reason: "turn",
          state: "completed",
        },
        { approvalId: "approval_remote", reason: "question" },
      ],
      recordedAt: AT,
      watch,
    });
    recordRemoteChildRead(database, {
      cursor: "3",
      events: [
        { childTurnId: "turn_remote", reason: "turn", state: "completed" },
      ],
      recordedAt: AT,
      watch,
    });
    expect(listRemoteChildWatches(database)[0]?.cursor).toBe("7");
    assignChildWakeBatches(database);
    expect(listPendingChildWakes(database, 0)).toEqual([
      {
        batchKey: "turn_remote",
        parentSessionId: parent,
        rowId: expect.any(Number),
        wakes: [
          {
            childDetail: "CHILD-DONE",
            childNode: "node-b",
            childSessionId: "session_remote",
            childTurnId: "turn_remote",
            reason: "turn",
            state: "completed",
          },
        ],
      },
    ]);
    const outcomes = database
      .prepare(
        "SELECT wake_key AS key, outcome FROM session_child_wakes ORDER BY rowid",
      )
      .all();
    expect(outcomes).toEqual([
      { key: "turn_remote", outcome: "pending" },
      { key: "approval_remote", outcome: "coalesced" },
    ]);
  });
});
