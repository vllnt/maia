import { DEFAULT_SESSION_LIST_PAGE_SIZE } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import { createSession } from "../index.js";

import { listSessions } from "./queries.js";
import { sessionCreateRequestDigest } from "./request-digest.js";

/** The reason a stored test turn records: none when it completed, a rejection when it never ran. */
const failureReasonOf = (turn: { neverRan?: boolean; state: string }) => {
  if (turn.state === "completed") return "";
  return turn.neverRan === true ? "turn_rejected" : "runtime_failed";
};

describe("Session list query", () => {
  it("reads a list without cursor or limit as the default-size first page", () => {
    const database = makeSessionTestDatabase();
    const created = Array.from(
      { length: DEFAULT_SESSION_LIST_PAGE_SIZE + 1 },
      (_, index) => {
        const parameters = {
          commandId: `command_list_${String(index)}`,
          expectedRevision: "0",
          workspaceId: "workspace_01",
        } as const;
        return createSession(
          database,
          {
            actorId: "actor_local_user",
            parameters,
            requestDigest: sessionCreateRequestDigest(parameters),
          },
          sessionTestRecordedAt,
        ).session.id;
      },
    );
    const first = listSessions(database, {});
    expect(first.items.map(({ id }) => id)).toEqual(
      created.slice(0, DEFAULT_SESSION_LIST_PAGE_SIZE),
    );
    expect(first.nextCursor).toBeDefined();
    expect(
      listSessions(database, { afterCursor: first.nextCursor }).items.map(
        ({ id }) => id,
      ),
    ).toEqual(created.slice(DEFAULT_SESSION_LIST_PAGE_SIZE));
    database.close();
  });

  it("filters by every label before the page is cut", () => {
    const database = makeSessionTestDatabase();
    const make = (index: number, labels?: Record<string, string>) => {
      const parameters = {
        commandId: `command_label_${String(index)}`,
        expectedRevision: "0",
        ...(labels === undefined ? {} : { labels }),
        role: "worker",
        workspaceId: "workspace_01",
      } as const;
      return createSession(
        database,
        {
          actorId: "actor_local_user",
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      ).session.id;
    };
    const ids = [
      make(0, { lane: "a", owner: "ana" }),
      make(1),
      make(2, { owner: "ana" }),
      make(3, { lane: "a", owner: "bo" }),
      make(4, { lane: "a", owner: "ana" }),
    ];
    const listed = (labels: Record<string, string>, limit?: number) =>
      listSessions(database, {
        labels,
        ...(limit === undefined ? {} : { limit }),
      });
    expect(listed({ owner: "ana" }).items.map(({ id }) => id)).toEqual([
      ids[0],
      ids[2],
      ids[4],
    ]);
    expect(
      listed({ lane: "a", owner: "ana" }).items.map(({ id }) => id),
    ).toEqual([ids[0], ids[4]]);
    expect(listed({ owner: "nobody" }).items).toEqual([]);
    const page = listed({ owner: "ana" }, 2);
    expect(page.items.map(({ id }) => id)).toEqual([ids[0], ids[2]]);
    expect(
      listSessions(database, {
        afterCursor: page.nextCursor,
        labels: { owner: "ana" },
      }).items.map(({ id }) => id),
    ).toEqual([ids[4]]);
    database.close();
  });
  it("lists settled Sessions before the page is cut, with the reason and the idle time", () => {
    const database = makeSessionTestDatabase();
    const now = "2026-11-04T12:00:00.000Z";
    const hoursAgo = (hours: number) =>
      new Date(Date.parse(now) - hours * 3_600_000).toISOString();
    const make = (index: number) => {
      const parameters = {
        commandId: `command_settled_${String(index)}`,
        expectedRevision: "0",
        workspaceId: "workspace_01",
      } as const;
      return createSession(
        database,
        {
          actorId: "actor_local_user",
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      ).session.id;
    };
    const ids = Array.from({ length: 10 }, (_, index) => make(index));
    const set = (
      id: string | undefined,
      change: { activity: string; state: string; updatedAt: string },
    ) =>
      database
        .prepare(
          "UPDATE sessions SET state = ?, activity = ?, updated_at = ? WHERE session_id = ?",
        )
        .run(change.state, change.activity, change.updatedAt, id ?? "");
    set(ids[0], {
      activity: "stopped",
      state: "stopped",
      updatedAt: hoursAgo(1),
    });
    set(ids[1], {
      activity: "stopped",
      state: "failed",
      updatedAt: hoursAgo(1),
    });
    set(ids[2], {
      activity: "idle",
      state: "running",
      updatedAt: hoursAgo(30),
    });
    set(ids[3], { activity: "idle", state: "running", updatedAt: hoursAgo(2) });
    set(ids[4], {
      activity: "working",
      state: "running",
      updatedAt: hoursAgo(30),
    });
    set(ids[5], {
      activity: "stopped",
      state: "stopped",
      updatedAt: hoursAgo(30),
    });
    database
      .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
      .run(hoursAgo(1), ids[5] ?? "");
    set(ids[6], {
      activity: "idle",
      state: "running",
      updatedAt: hoursAgo(30),
    });
    const addTurn = (
      id: string | undefined,
      turn: { neverRan?: boolean; state: string; updatedAt: string },
    ) => {
      const key = `${id ?? ""}_${turn.state}`;
      database
        .prepare(
          `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
           VALUES (?, ?, 'test.command', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
        )
        .run(`command_${key}`, `receipt_${key}`, turn.updatedAt, id ?? "");
      database
        .prepare(
          `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text, runtime_turn_id, response_text, failure_reason, revision, session_revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'input', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), 1, 1, ?, ?)`,
        )
        .run(
          `turn_${key}`,
          id ?? "",
          `command_${key}`,
          turn.state,
          turn.neverRan === true ? "" : `runtime_${key}`,
          turn.state === "completed" ? "output" : "",
          failureReasonOf(turn),
          turn.updatedAt,
          turn.updatedAt,
        );
    };
    addTurn(ids[6], { state: "completed", updatedAt: hoursAgo(1) });
    set(ids[7], { activity: "idle", state: "running", updatedAt: hoursAgo(1) });
    addTurn(ids[7], { state: "failed", updatedAt: hoursAgo(30) });
    set(ids[8], {
      activity: "idle",
      state: "running",
      updatedAt: hoursAgo(30),
    });
    addTurn(ids[8], { state: "failed", updatedAt: hoursAgo(1) });
    set(ids[9], { activity: "idle", state: "running", updatedAt: hoursAgo(1) });
    addTurn(ids[9], { state: "completed", updatedAt: hoursAgo(2) });
    addTurn(ids[9], {
      neverRan: true,
      state: "failed",
      updatedAt: hoursAgo(1),
    });
    database
      .prepare("UPDATE sessions SET status = 'done' WHERE session_id IN (?, ?)")
      .run(ids[6] ?? "", ids[9] ?? "");
    const settled = (parameters: { idleForSeconds?: number; limit?: number }) =>
      listSessions(
        database,
        { settled: true, ...parameters },
        { now, stalledSessionIds: [] },
      );
    const reasons = (parameters: { idleForSeconds?: number }) =>
      settled(parameters).items.map(({ id, settledReason }) => [
        id,
        settledReason,
      ]);
    expect(reasons({})).toEqual([
      [ids[0], "stopped"],
      [ids[1], "failed"],
      [ids[2], "idle"],
      [ids[6], "idle"],
      [ids[7], "idle"],
      [ids[9], "idle"],
    ]);
    expect(reasons({ idleForSeconds: 7200 })).toEqual([
      [ids[0], "stopped"],
      [ids[1], "failed"],
      [ids[2], "idle"],
      [ids[3], "idle"],
      [ids[6], "idle"],
      [ids[7], "idle"],
      [ids[9], "idle"],
    ]);
    expect(
      settled({}).items.map(({ id, settledReason, status }) => [
        id,
        settledReason,
        status,
      ]),
    ).toContainEqual([ids[6], "idle", "done"]);
    expect(settled({}).items.find(({ id }) => id === ids[9])).toMatchObject({
      settledReason: "idle",
      status: "done",
    });
    const page = settled({ limit: 2 });
    expect(page.items.map(({ id }) => id)).toEqual([ids[0], ids[1]]);
    expect(
      listSessions(
        database,
        { afterCursor: page.nextCursor, settled: true },
        { now, stalledSessionIds: [] },
      ).items.map(({ id }) => id),
    ).toEqual([ids[2], ids[6], ids[7], ids[9]]);
    expect(
      listSessions(database, {}).items.every(
        (item) => item.settledReason === undefined,
      ),
    ).toBe(true);
    expect(() => listSessions(database, { settled: true })).toThrow(/clock/u);
    database.close();
  });
});
