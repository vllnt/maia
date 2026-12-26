import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_SESSION_PENDING_TURNS,
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  MAX_TURN_RESPONSE_BYTES,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../../../storage/journal/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/connection-access.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  failSessionActivation,
  listSessionEvents,
  listSessions,
  showSession,
  startSession,
} from "../../storage/index.js";
import {
  lastTurnFailedSql,
  readSession,
  reportUnreadableFailures,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  type UnreadableFailure,
} from "../../storage/record/index.js";

import {
  claimAdoptedQueuedTurn,
  claimNextQueuedTurn,
  completeTurn,
  failPendingSessionTurns,
  failPendingSessionTurnsForRepositoryChange,
  failTurn,
  interruptTurn,
  markTurnRunning,
  reconcileInFlightTurns,
  recordTurnCompaction,
} from "./lifecycle/index.js";
import { listCompletedTurns, type TurnListEnd } from "./queue/index.js";
import { cancelQueuedTurn, readTurnQueue } from "./queue/index.js";
import { sendTurn } from "./queue/index.js";
import {
  listManagedPiHistory,
  readForkTurn,
  readRerunTurn,
  showTurn,
} from "./record/index.js";
import { readTurn } from "./record/index.js";
import {
  turnCancelRequestDigest,
  turnSendRequestDigest,
} from "./record/index.js";

const actorId = "actor_local_user";

const send = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => {
  const parameters = {
    ...input,
    input: { text: `Prompt for ${input.commandId}`, type: "text" },
  } as const;
  return sendTurn(
    database,
    {
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    "2026-08-10T08:00:04.000Z",
  );
};

describe("durable session turns", () => {
  let database: DatabaseSync;
  let sessionId: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  it("projects completed managed Pi history in durable order", () => {
    const created = send(database, {
      commandId: "command_history_complete",
      expectedRevision: "3",
      sessionId,
    });
    const claimed = claimNextQueuedTurn(
      database,
      sessionId,
      "2026-08-10T08:00:05.000Z",
    );
    if (claimed === undefined) throw new Error("Expected a claimed turn.");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_history", turnId: created.turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    completeTurn(
      database,
      { responseText: "History response", turnId: created.turn.id },
      "2026-08-10T08:00:07.000Z",
    );
    send(database, {
      commandId: "command_history_queued",
      expectedRevision: "7",
      sessionId,
    });

    expect(listManagedPiHistory(database, sessionId)).toEqual([
      {
        inputText: "Prompt for command_history_complete",
        responseText: "History response",
      },
    ]);
  });

  it("lists the newest completed turns oldest first, as of a time, so a retried fork reads the same turns", () => {
    const complete = (commandId: string, revision: string, at: string) => {
      const sent = send(database, {
        commandId,
        expectedRevision: revision,
        sessionId,
      });
      claimNextQueuedTurn(database, sessionId, at);
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${commandId}`, turnId: sent.turn.id },
        at,
      );
      completeTurn(
        database,
        { responseText: `Response ${commandId}`, turnId: sent.turn.id },
        at,
      );
    };
    complete("first", "3", "2026-08-10T08:00:07.000Z");
    const second = send(database, {
      commandId: "queued",
      expectedRevision: "7",
      sessionId,
    });
    const read = (asOf: string, limit = 10) =>
      listCompletedTurns(database, { asOf, limit, sessionId });

    expect(read("2026-08-10T08:00:20.000Z")).toMatchObject([
      { inputText: "Prompt for first", responseText: "Response first" },
    ]);
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:10.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_queued", turnId: second.turn.id },
      "2026-08-10T08:00:11.000Z",
    );
    completeTurn(
      database,
      { responseText: "Response queued", turnId: second.turn.id },
      "2026-08-10T08:00:12.000Z",
    );

    expect(read("2026-08-10T08:00:09.000Z")).toHaveLength(1);
    expect(
      read("2026-08-10T08:00:20.000Z").map(({ inputText }) => inputText),
    ).toEqual(["Prompt for first", "Prompt for queued"]);
    expect(
      read("2026-08-10T08:00:20.000Z", 1).map(({ inputText }) => inputText),
    ).toEqual(["Prompt for queued"]);
  });

  it("keeps the executor's own ID of a turn that starts with one", () => {
    const sent = send(database, {
      commandId: "command_native",
      expectedRevision: "3",
      sessionId,
    });
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      {
        nativeTurnId: "codex-turn-1",
        runtimeTurnId: "runtime_native",
        turnId: sent.turn.id,
      },
      "2026-08-10T08:00:06.000Z",
    );

    expect(
      database
        .prepare(
          "SELECT native_turn_id AS id FROM session_turns WHERE turn_id = ?",
        )
        .get(sent.turn.id),
    ).toEqual({ id: "codex-turn-1" });
  });

  it("bounds the listed completed turns at a turn and names the turn a fork stops at", () => {
    const turnIds: string[] = [];
    ["first", "second", "third"].forEach((commandId, index) => {
      const at = `2026-08-10T08:00:0${String(index + 5)}.000Z`;
      const sent = send(database, {
        commandId,
        expectedRevision: String(3 + 4 * index),
        sessionId,
      });
      claimNextQueuedTurn(database, sessionId, at);
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${commandId}`, turnId: sent.turn.id },
        at,
      );
      completeTurn(
        database,
        { responseText: `Response ${commandId}`, turnId: sent.turn.id },
        at,
      );
      turnIds.push(sent.turn.id);
    });
    const [first, second, third] = turnIds;
    const asOf = "2026-08-10T08:00:20.000Z";
    const listed = (end?: TurnListEnd) =>
      listCompletedTurns(database, {
        asOf,
        limit: 10,
        sessionId,
        ...(end === undefined ? {} : { end }),
      }).map(({ inputText }) => inputText);
    const through = (throughTurnId: string) => listed({ throughTurnId });

    expect(through(second ?? "")).toEqual([
      "Prompt for first",
      "Prompt for second",
    ]);
    expect(through(third ?? "")).toHaveLength(3);
    expect(listed()).toHaveLength(3);
    expect(through("turn_absent")).toEqual([]);
    expect(listed({ beforeTurnId: second ?? "" })).toEqual([
      "Prompt for first",
    ]);
    expect(listed({ beforeTurnId: first ?? "" })).toEqual([]);
    const rerun = readRerunTurn(database, { sessionId, turnId: second ?? "" });
    expect(rerun).toMatchObject({
      id: second,
      inputText: "Prompt for second",
      sentFiles: false,
    });
    expect(rerun?.handoffFrom).toBeNull();
    expect(readForkTurn(database, { sessionId })).toEqual({
      id: third,
      newest: true,
    });
    expect(readForkTurn(database, { sessionId, turnId: first })).toEqual({
      id: first,
      newest: false,
    });
    expect(
      readForkTurn(database, { sessionId, turnId: "turn_absent" }),
    ).toBeUndefined();
    const queued = send(database, {
      commandId: "queued_after",
      expectedRevision: "15",
      sessionId,
    });
    expect(readForkTurn(database, { sessionId })).toEqual({
      id: third,
      newest: false,
    });
    expect(
      readForkTurn(database, { sessionId, turnId: queued.turn.id }),
    ).toBeUndefined();
    expect(
      readRerunTurn(database, { sessionId, turnId: queued.turn.id }),
    ).toBeUndefined();
  });

  it("names the newest turn with output on the Session, in show and in list", () => {
    expect(
      showSession(database, sessionId).session.latestTurnId,
    ).toBeUndefined();
    const first = send(database, {
      commandId: "command_latest_first",
      expectedRevision: "3",
      sessionId,
    });
    expect(
      showSession(database, sessionId).session.latestTurnId,
    ).toBeUndefined();
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_latest", turnId: first.turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    expect(showSession(database, sessionId).session.latestTurnId).toBe(
      first.turn.id,
    );
    completeTurn(
      database,
      { responseText: "Latest response", turnId: first.turn.id },
      "2026-08-10T08:00:07.000Z",
    );
    send(database, {
      commandId: "command_latest_second",
      expectedRevision: "7",
      sessionId,
    });
    expect(showSession(database, sessionId).session.latestTurnId).toBe(
      first.turn.id,
    );
    expect(
      listSessions(database, {}).items.map((item) => item.latestTurnId),
    ).toEqual([first.turn.id]);
  });

  it("keeps the latest turn on the one that ran when a later turn failed before it ran", () => {
    const first = send(database, {
      commandId: "command_ran_first",
      expectedRevision: "3",
      sessionId,
    });
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_ran", turnId: first.turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    completeTurn(
      database,
      { responseText: "Ran", turnId: first.turn.id },
      "2026-08-10T08:00:07.000Z",
    );
    const rejected = send(database, {
      commandId: "command_ran_rejected",
      expectedRevision: "7",
      sessionId,
    });
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:08.000Z");
    failTurn(
      database,
      {
        reason: "runtime_failed",
        state: "failed",
        turnId: rejected.turn.id,
      },
      "2026-08-10T08:00:09.000Z",
    );
    expect(showSession(database, sessionId).session.latestTurnId).toBe(
      first.turn.id,
    );
    const queued = send(database, {
      commandId: "command_ran_queued",
      expectedRevision: readSession(database, sessionId).revision,
      sessionId,
    });
    failPendingSessionTurnsForRepositoryChange(
      database,
      sessionId,
      "2026-08-10T08:00:10.000Z",
    );
    expect(showTurn(database, queued.turn.id).turn.state).toBe("failed");
    expect(showSession(database, sessionId).session.latestTurnId).toBe(
      first.turn.id,
    );
  });

  it("refuses to send a turn to a terminal or an unknown ID", () => {
    ["session_missing", `terminal_${"0".repeat(32)}`].forEach((missing) => {
      expect(() =>
        send(database, {
          commandId: `command_${missing.slice(0, 8)}`,
          expectedRevision: "1",
          sessionId: missing,
        }),
      ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    });
  });

  it("atomically accepts, replays, shows, and journals a queued turn", () => {
    const created = send(database, {
      commandId: "command_turn_send",
      expectedRevision: "3",
      sessionId,
    });
    const duplicate = send(database, {
      commandId: "command_turn_send",
      expectedRevision: "3",
      sessionId,
    });

    expect(created).toMatchObject({
      delivery: "new",
      method: "turn.send",
      receipt: { target: { type: "turn" } },
      turn: { sessionRevision: "4", state: "queued" },
    });
    expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
    expect(showTurn(database, created.turn.id)).toEqual({
      method: "turn.show",
      turn: created.turn,
    });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "3",
        limit: 8,
        sessionId,
      }).items,
    ).toEqual([
      expect.objectContaining({
        eventType: "turn.queued",
        payload: expect.objectContaining({ turnId: created.turn.id }),
        sessionCursor: "4",
      }),
    ]);
  });

  it("rejects a saturated turn-send session revision before any durable write", () => {
    database
      .prepare("UPDATE sessions SET revision = ? WHERE session_id = ?")
      .run(MAX_SIGNED_SQLITE_INTEGER, sessionId);
    database
      .prepare(
        `UPDATE aggregate_revisions SET revision = ?
         WHERE aggregate_type = 'session' AND aggregate_id = ?`,
      )
      .run(MAX_SIGNED_SQLITE_INTEGER, sessionId);
    const snapshot = () =>
      database
        .prepare(
          `SELECT
            (SELECT count(*) FROM session_turns) AS turns,
            (SELECT count(*) FROM command_receipts
              WHERE method = 'turn.send') AS receipts,
            (SELECT count(*) FROM domain_events) AS events,
            (SELECT CAST(revision AS TEXT) FROM sessions
              WHERE session_id = ?) AS revision`,
        )
        .get(sessionId);
    const before = snapshot();
    const input = {
      commandId: "command_turn_send_saturated",
      expectedRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
      sessionId,
    };
    expect(() => send(database, input)).toThrow(NodeRuntimeError);
    expect(() => send(database, input)).toThrow(/exhausted/u);
    expect(snapshot()).toEqual(before);
  });

  it("advances turn send to the signed maximum and replays it exactly", () => {
    const previousRevision = MAX_SIGNED_SQLITE_INTEGER - 1n;
    database
      .prepare("UPDATE sessions SET revision = ? WHERE session_id = ?")
      .run(previousRevision, sessionId);
    database
      .prepare(
        `UPDATE aggregate_revisions SET revision = ?
         WHERE aggregate_type = 'session' AND aggregate_id = ?`,
      )
      .run(previousRevision, sessionId);
    const input = {
      commandId: "command_turn_send_maximum",
      expectedRevision: previousRevision.toString(),
      sessionId,
    };
    const created = send(database, input);
    const duplicate = send(database, input);
    expect(created).toMatchObject({
      delivery: "new",
      turn: { sessionRevision: MAX_SIGNED_SQLITE_INTEGER.toString() },
    });
    expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
    expect(
      database.prepare("SELECT count(*) AS value FROM session_turns").get(),
    ).toEqual({ value: 1 });
  });

  it("rejects a saturated Turn revision before lifecycle or Session writes", () => {
    const turn = send(database, {
      commandId: "command_turn_lifecycle_saturated",
      expectedRevision: "3",
      sessionId,
    }).turn;
    database
      .prepare("UPDATE session_turns SET revision = ? WHERE turn_id = ?")
      .run(MAX_SIGNED_SQLITE_INTEGER, turn.id);
    const snapshot = () =>
      database
        .prepare(
          `SELECT
            (SELECT state FROM session_turns WHERE turn_id = ?) AS turnState,
            (SELECT CAST(revision AS TEXT) FROM session_turns
              WHERE turn_id = ?) AS turnRevision,
            (SELECT CAST(revision AS TEXT) FROM sessions
              WHERE session_id = ?) AS sessionRevision,
            (SELECT count(*) FROM domain_events) AS events`,
        )
        .get(turn.id, turn.id, sessionId);
    const before = snapshot();
    expect(() =>
      claimNextQueuedTurn(database, sessionId, sessionTestRecordedAt),
    ).toThrow(/exhausted/u);
    expect(snapshot()).toEqual(before);
  });

  it("advances Turn and Session lifecycle revisions to the signed maximum", () => {
    const turn = send(database, {
      commandId: "command_turn_lifecycle_maximum",
      expectedRevision: "3",
      sessionId,
    }).turn;
    const previousRevision = MAX_SIGNED_SQLITE_INTEGER - 1n;
    database
      .prepare("UPDATE session_turns SET revision = ? WHERE turn_id = ?")
      .run(previousRevision, turn.id);
    database
      .prepare("UPDATE sessions SET revision = ? WHERE session_id = ?")
      .run(previousRevision, sessionId);
    database
      .prepare(
        `UPDATE aggregate_revisions SET revision = ?
         WHERE aggregate_type = 'session' AND aggregate_id = ?`,
      )
      .run(previousRevision, sessionId);
    expect(
      claimNextQueuedTurn(database, sessionId, sessionTestRecordedAt),
    ).toMatchObject({
      revision: MAX_SIGNED_SQLITE_INTEGER.toString(),
      sessionRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
      state: "dispatching",
    });
  });

  it("recovers the original command result after the durable turn advances", () => {
    const created = send(database, {
      commandId: "command_turn_recovery",
      expectedRevision: "3",
      sessionId,
    });
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_recovery", turnId: created.turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    completeTurn(
      database,
      { responseText: "done", turnId: created.turn.id },
      "2026-08-10T08:00:07.000Z",
    );

    expect(
      send(database, {
        commandId: "command_turn_recovery",
        expectedRevision: "3",
        sessionId,
      }),
    ).toEqual({ ...created, delivery: "duplicate" });
    expect(showTurn(database, created.turn.id).turn).toMatchObject({
      responseText: "done",
      state: "completed",
    });
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM command_receipts WHERE command_id = ?",
        )
        .get(created.receipt.commandId),
    ).toEqual({ value: 1 });
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM session_turns WHERE turn_id = ?",
        )
        .get(created.turn.id),
    ).toEqual({ value: 1 });
  });

  it("tells how to make a Session that is not running take a turn", () => {
    const parameters = {
      commandId: "command_session_create_idle",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const idle = createSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    ).session.id;
    expect(() =>
      send(database, {
        commandId: "command_turn_idle",
        expectedRevision: "1",
        sessionId: idle,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message:
          "The session is idle, not running: start it, then send the turn.",
      }),
    );
  });

  it("rejects stale revisions and changed replays without partial writes", () => {
    expect(() =>
      send(database, {
        commandId: "command_turn_stale",
        expectedRevision: "2",
        sessionId,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message:
          "The session revision changed before the turn was accepted: it is now 3; retry at that revision with the same command id.",
        retryable: true,
      }),
    );
    const created = send(database, {
      commandId: "command_turn_digest",
      expectedRevision: "3",
      sessionId,
    });
    expect(() =>
      send(database, {
        commandId: "command_turn_digest",
        expectedRevision: "4",
        sessionId,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(
      database.prepare("SELECT count(*) AS value FROM session_turns").get(),
    ).toEqual({ value: 1 });
    expect(showTurn(database, created.turn.id).turn.state).toBe("queued");
  });

  it("persists dispatch, start, completion, usage, and ordered session cursors", () => {
    const queued = send(database, {
      commandId: "command_turn_lifecycle",
      expectedRevision: "3",
      sessionId,
    }).turn;
    expect(
      claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z"),
    ).toMatchObject({
      revision: "2",
      sessionRevision: "5",
      state: "dispatching",
    });
    expect(
      markTurnRunning(
        database,
        { runtimeTurnId: "runtime_turn_01", turnId: queued.id },
        "2026-08-10T08:00:06.000Z",
      ),
    ).toMatchObject({ revision: "3", sessionRevision: "6", state: "running" });
    const completed = completeTurn(
      database,
      {
        responseText: "Repository inspected.",
        tokenUsage: {
          cachedInputTokens: 2,
          inputTokens: 10,
          modelCallCount: 3,
          outputTokens: 4,
          reasoningOutputTokens: 1,
          totalTokens: 14,
        },
        turnId: queued.id,
      },
      "2026-08-10T08:00:07.000Z",
    );
    expect(completed).toMatchObject({
      responseText: "Repository inspected.",
      revision: "4",
      sessionRevision: "7",
      state: "completed",
      tokenUsage: { modelCallCount: 3, totalTokens: 14 },
    });
    /* A Session bound to no executor, whose runtime reported no model or cost, keeps none. */
    expect(completed).not.toHaveProperty("harness");
    expect(completed).not.toHaveProperty("model");
    expect(completed).not.toHaveProperty("reportedCostUsd");
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "3",
        limit: 8,
        sessionId,
      }).items.map(({ eventType, sessionCursor }) => ({
        eventType,
        sessionCursor,
      })),
    ).toEqual([
      { eventType: "turn.queued", sessionCursor: "4" },
      { eventType: "turn.dispatching", sessionCursor: "5" },
      { eventType: "turn.started", sessionCursor: "6" },
      { eventType: "turn.completed", sessionCursor: "7" },
    ]);
  });

  it("records a compaction of a dispatching or running turn as one turn event, and none for an ended turn", () => {
    const queued = send(database, {
      commandId: "command_turn_compaction",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    expect(
      recordTurnCompaction(
        database,
        { trigger: "manual", turnId: queued.id },
        "2026-08-10T08:00:05.500Z",
      ),
    ).toBe(true);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_compaction", turnId: queued.id },
      "2026-08-10T08:00:06.000Z",
    );
    expect(
      recordTurnCompaction(
        database,
        {
          tokensAfter: 63_000,
          tokensBefore: 274_000,
          trigger: "auto",
          turnId: queued.id,
        },
        "2026-08-10T08:00:06.500Z",
      ),
    ).toBe(true);
    completeTurn(
      database,
      { responseText: "Done.", turnId: queued.id },
      "2026-08-10T08:00:07.000Z",
    );
    expect(
      recordTurnCompaction(
        database,
        { trigger: "auto", turnId: queued.id },
        "2026-08-10T08:00:08.000Z",
      ),
    ).toBe(false);
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "3",
        limit: 8,
        sessionId,
      }).items.map(({ eventType, payload, sessionCursor }) => ({
        eventType,
        sessionCursor,
        ...(eventType === "turn.compacted" ? { payload } : {}),
      })),
    ).toEqual([
      { eventType: "turn.queued", sessionCursor: "4" },
      { eventType: "turn.dispatching", sessionCursor: "5" },
      {
        eventType: "turn.compacted",
        payload: { trigger: "manual", turnId: queued.id },
        sessionCursor: "6",
      },
      { eventType: "turn.started", sessionCursor: "7" },
      {
        eventType: "turn.compacted",
        payload: {
          tokensAfter: 63_000,
          tokensBefore: 274_000,
          trigger: "auto",
          turnId: queued.id,
        },
        sessionCursor: "8",
      },
      { eventType: "turn.completed", sessionCursor: "9" },
    ]);
  });

  it("keeps a completed turn's executor, account, model and reported cost, and only a model and cost the protocol carries", () => {
    const connectionId = seedTestConnection(database, "usage", {
      executor: "claude-code",
    });
    grantTestConnection(database, connectionId, {
      id: "project_01",
      kind: "project",
    });
    const createParameters = {
      commandId: "command_vendor_create_usage",
      connectionId,
      expectedRevision: "0",
      model: "claude-chosen",
      workspaceId: "workspace_01",
    } as const;
    const vendorSessionId = createSession(
      database,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      sessionTestRecordedAt,
    ).session.id;
    const startParameters = {
      commandId: "command_vendor_start_usage",
      expectedRevision: "1",
      sessionId: vendorSessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        maximumActiveSessions: 64,
        parameters: startParameters,
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      "2026-08-10T08:00:01.000Z",
    );
    claimQueuedSessionActivation(
      database,
      vendorSessionId,
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_usage",
        runtimeThreadId: "runtime_thread_usage",
        sessionId: vendorSessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    const run = (commandId: string, revision: string, at: number) => {
      const sent = send(database, {
        commandId,
        expectedRevision: revision,
        sessionId: vendorSessionId,
      }).turn;
      claimNextQueuedTurn(
        database,
        vendorSessionId,
        `2026-08-10T08:00:${String(at)}.000Z`,
      );
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${commandId}`, turnId: sent.id },
        `2026-08-10T08:00:${String(at + 1)}.000Z`,
      );
      return sent.id;
    };
    const reported = run("command_usage_reported", "3", 10);
    expect(
      completeTurn(
        database,
        {
          model: "claude-reported",
          reportedSessionCostUsd: 0.0125,
          responseText: "Done.",
          tokenUsage: {
            cachedInputTokens: 2,
            cacheWriteTokens: 5,
            inputTokens: 10,
            outputTokens: 4,
            reasoningOutputTokens: 0,
            totalTokens: 14,
          },
          turnId: reported,
        },
        "2026-08-10T08:00:12.000Z",
      ),
    ).toMatchObject({
      harness: "claude-code",
      model: "claude-reported",
      reportedCostUsd: 0.0125,
      tokenUsage: { cachedInputTokens: 2, cacheWriteTokens: 5 },
    });
    const unreadable = run("command_usage_unreadable", "7", 20);
    const fallback = completeTurn(
      database,
      {
        model: "not a model id",
        reportedSessionCostUsd: -1,
        responseText: "Done.",
        turnId: unreadable,
      },
      "2026-08-10T08:00:22.000Z",
    );
    expect(fallback).toMatchObject({
      harness: "claude-code",
      model: "claude-chosen",
    });
    expect(fallback).not.toHaveProperty("reportedCostUsd");
    expect(readTurn(database, reported)).toMatchObject({
      model: "claude-reported",
      reportedCostUsd: 0.0125,
    });
    expect(
      database
        .prepare(
          `SELECT connection_id AS connectionId, harness, model,
             reported_cost_usd AS cost, reported_session_cost_usd AS total
           FROM session_turns WHERE session_id = ? ORDER BY sequence`,
        )
        .all(vendorSessionId),
    ).toEqual([
      {
        connectionId: "connection_usage",
        cost: 0.0125,
        harness: "claude-code",
        model: "claude-reported",
        total: 0.0125,
      },
      {
        connectionId: "connection_usage",
        cost: JSON.parse("null"),
        harness: "claude-code",
        model: "claude-chosen",
        total: JSON.parse("null"),
      },
    ]);
  });

  it("derives each turn's own cost from the vendor's running total, and a lower total starts a new count", () => {
    const totals = [0.25, undefined, 0.75, 0.1];
    const costs = totals.map((total, index) => {
      const commandId = `command_cost_${String(index)}`;
      const sent = send(database, {
        commandId,
        expectedRevision: String(3 + 4 * index),
        sessionId,
      }).turn;
      claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${commandId}`, turnId: sent.id },
        "2026-08-10T08:00:06.000Z",
      );
      const completed = completeTurn(
        database,
        {
          responseText: "Done.",
          ...(total === undefined ? {} : { reportedSessionCostUsd: total }),
          turnId: sent.id,
        },
        "2026-08-10T08:00:07.000Z",
      );
      return "reportedCostUsd" in completed
        ? completed.reportedCostUsd
        : undefined;
    });
    /* The second turn reported none, so the third rises from the first's total; the last total fell, a new count. */
    expect(costs).toEqual([0.25, undefined, 0.5, 0.1]);
  });

  it("uses completion order for cost when a native wake runs ahead of an older queued turn", () => {
    const queued = Array.from(
      { length: 4 },
      (_, index) =>
        send(database, {
          commandId: `command_adopted_cost_${String(index)}`,
          expectedRevision: readSession(database, sessionId).revision,
          sessionId,
        }).turn,
    );
    const recordedAt = "2026-08-10T08:00:07.000Z";
    const costs = [0, 2, 1, 3].map((queuedIndex, completionIndex) => {
      const expected = queued[queuedIndex];
      if (expected === undefined) throw new Error("Expected a queued turn.");
      const claimed =
        queuedIndex === 2
          ? claimAdoptedQueuedTurn(database, sessionId, {
              adoptedTurnId: expected.id,
              recordedAt,
            })
          : claimNextQueuedTurn(database, sessionId, recordedAt);
      expect(claimed?.id).toBe(expected.id);
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${expected.id}`, turnId: expected.id },
        recordedAt,
      );
      const completed = completeTurn(
        database,
        {
          reportedSessionCostUsd: completionIndex + 1,
          responseText: "Done.",
          turnId: expected.id,
        },
        recordedAt,
      );
      expect(showSession(database, sessionId).session.latestTurnId).toBe(
        expected.id,
      );
      return "reportedCostUsd" in completed
        ? completed.reportedCostUsd
        : undefined;
    });
    expect(costs).toEqual([1, 1, 1, 1]);
  });

  it("bounds the recoverable pending queue and releases capacity on completion", () => {
    const revision = Array.from({ length: 8 }).reduce<bigint>(
      (current, _, index) => {
        send(database, {
          commandId: `command_turn_capacity_${String(index)}`,
          expectedRevision: current.toString(),
          sessionId,
        });
        return current + 1n;
      },
      3n,
    );
    expect(() =>
      send(database, {
        commandId: "command_turn_capacity_excess",
        expectedRevision: revision.toString(),
        sessionId,
      }),
    ).toThrow(
      expect.objectContaining({ code: "turn_queue_full", retryable: false }),
    );

    const active = claimNextQueuedTurn(
      database,
      sessionId,
      "2026-08-10T08:00:05.000Z",
    );
    expect(active).toBeDefined();
    if (active === undefined) throw new Error("A queued turn was not claimed.");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_capacity", turnId: active.id },
      "2026-08-10T08:00:06.000Z",
    );
    completeTurn(
      database,
      { responseText: "done", turnId: active.id },
      "2026-08-10T08:00:07.000Z",
    );
    expect(() =>
      send(database, {
        commandId: "command_turn_capacity_recovered",
        expectedRevision: (revision + 3n).toString(),
        sessionId,
      }),
    ).not.toThrow();
  });

  it("stores an oversized response cut at the byte bound and refuses one past it at the SQLite boundary", () => {
    const turn = send(database, {
      commandId: "command_turn_oversized_response",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_oversized", turnId: turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    // 32,769 bytes: the bound falls inside the last two-byte character.
    const oversized = `x${"é".repeat(MAX_TURN_RESPONSE_BYTES / 2)}`;

    const completed = completeTurn(
      database,
      { responseText: oversized, turnId: turn.id },
      "2026-08-10T08:00:07.000Z",
    );

    expect(completed).toMatchObject({
      responseText: `x${"é".repeat(MAX_TURN_RESPONSE_BYTES / 2 - 1)}`,
      state: "completed",
    });
    const event = database
      .prepare(
        `SELECT payload_json AS payload FROM domain_events
         WHERE event_type = 'turn.completed'`,
      )
      .get() as { readonly payload: string };
    expect(JSON.parse(event.payload)).toMatchObject({
      outputDigest: createHash("sha256").update(oversized).digest("hex"),
    });
    expect(() =>
      database
        .prepare(
          `UPDATE session_turns SET state = 'completed', response_text = ?,
           updated_at = ? WHERE turn_id = ?`,
        )
        .run(oversized, "2026-08-10T08:00:07.000Z", turn.id),
    ).toThrow();
  });

  it("enforces persisted input and terminal-state checks at the SQLite boundary", () => {
    const turn = send(database, {
      commandId: "command_turn_database_checks",
      expectedRevision: "3",
      sessionId,
    }).turn;

    expect(() =>
      database
        .prepare("UPDATE session_turns SET input_text = '' WHERE turn_id = ?")
        .run(turn.id),
    ).toThrow();
    expect(() =>
      database
        .prepare("UPDATE session_turns SET input_text = ? WHERE turn_id = ?")
        .run("🧠".repeat(4097), turn.id),
    ).toThrow();
    expect(() =>
      database
        .prepare(
          `UPDATE session_turns SET state = 'outcome-unknown',
           failure_reason = 'approval_required' WHERE turn_id = ?`,
        )
        .run(turn.id),
    ).toThrow();
    expect(() =>
      database
        .prepare("UPDATE session_turns SET state = 'failed' WHERE turn_id = ?")
        .run(turn.id),
    ).toThrow();
    expect(() =>
      database
        .prepare(
          "UPDATE session_turns SET state = 'interrupted' WHERE turn_id = ?",
        )
        .run(turn.id),
    ).toThrow();
    expect(showTurn(database, turn.id).turn).toMatchObject({
      input: { text: "Prompt for command_turn_database_checks" },
      state: "queued",
    });
  });

  it("persists a native interruption as its own terminal state and event", () => {
    const turn = send(database, {
      commandId: "command_turn_interrupted",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_interrupted", turnId: turn.id },
      "2026-08-10T08:00:06.000Z",
    );

    expect(
      interruptTurn(database, turn.id, "2026-08-10T08:00:07.000Z"),
    ).toMatchObject({ state: "interrupted" });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "6",
        limit: 8,
        sessionId,
      }).items,
    ).toEqual([
      expect.objectContaining({
        eventType: "turn.interrupted",
        payload: { turnId: turn.id },
      }),
    ]);
  });

  it("persists and shows why a runtime failed a turn", () => {
    const turn = send(database, {
      commandId: "command_turn_failed_detail",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_failed_detail", turnId: turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    const failure = {
      code: "authentication_failed",
      message: "The model provider rejected the credentials (HTTP 401).",
    };

    expect(
      failTurn(
        database,
        { failure, reason: "runtime_failed", state: "failed", turnId: turn.id },
        "2026-08-10T08:00:07.000Z",
      ),
    ).toMatchObject({
      failure,
      failureReason: "runtime_failed",
      state: "failed",
    });
    expect(showTurn(database, turn.id).turn).toMatchObject({ failure });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "6",
        limit: 8,
        sessionId,
      }).items.at(-1),
    ).toMatchObject({
      eventType: "turn.failed",
      payload: { failure, reason: "runtime_failed", state: "failed" },
    });
  });

  it("flags a running Session only while its latest turn failed or is unknown", () => {
    const flagged = () =>
      database
        .prepare(
          `SELECT ${lastTurnFailedSql("s.session_id")} AS flagged
           FROM sessions s WHERE s.session_id = ?`,
        )
        .get(sessionId)?.flagged === 1;
    const running = (commandId: string) => {
      const { turn } = send(database, {
        commandId,
        expectedRevision: readSession(database, sessionId).revision,
        sessionId,
      });
      claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${commandId}`, turnId: turn.id },
        "2026-08-10T08:00:06.000Z",
      );
      return turn.id;
    };
    const states: [string, boolean][] = [["none", flagged()]];
    const unknown = running("command_flag_unknown");
    failTurn(
      database,
      { reason: "runtime_exited", state: "outcome-unknown", turnId: unknown },
      "2026-08-10T08:00:07.000Z",
    );
    states.push(["outcome-unknown", flagged()]);
    const queued = send(database, {
      commandId: "command_flag_queued",
      expectedRevision: readSession(database, sessionId).revision,
      sessionId,
    }).turn;
    states.push(["queued", flagged()]);
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_flag_queued", turnId: queued.id },
      "2026-08-10T08:00:06.000Z",
    );
    interruptTurn(database, queued.id, "2026-08-10T08:00:07.000Z");
    states.push(["interrupted", flagged()]);
    const failed = running("command_flag_failed");
    failTurn(
      database,
      { reason: "runtime_failed", state: "failed", turnId: failed },
      "2026-08-10T08:00:07.000Z",
    );
    states.push(["failed", flagged()]);
    const completed = running("command_flag_completed");
    completeTurn(
      database,
      { responseText: "Done.", turnId: completed },
      "2026-08-10T08:00:07.000Z",
    );
    states.push(["completed", flagged()]);
    expect(states).toEqual([
      ["none", false],
      ["outcome-unknown", true],
      ["queued", false],
      ["interrupted", false],
      ["failed", true],
      ["completed", false],
    ]);
  });

  it("shows a turn whose stored failure is malformed without it and reports the turn once", () => {
    const turn = send(database, {
      commandId: "command_turn_failed_malformed",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_failed_malformed", turnId: turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    failTurn(
      database,
      {
        failure: { code: "runtime_failed", message: "Codex failed." },
        reason: "runtime_failed",
        state: "failed",
        turnId: turn.id,
      },
      "2026-08-10T08:00:07.000Z",
    );
    const unreadable: UnreadableFailure[] = [];
    reportUnreadableFailures(database, (failure) => {
      unreadable.push(failure);
    });
    const shown = [
      "failure_code = 'runtime-'",
      "failure_message = NULL",
      "failure_code = NULL",
    ].flatMap((change) => {
      database
        .prepare(
          `UPDATE session_turns SET failure_code = 'runtime_failed',
            failure_message = 'Codex failed.', ${change} WHERE turn_id = ?`,
        )
        .run(turn.id);
      return [showTurn(database, turn.id).turn, readTurn(database, turn.id)];
    });

    expect(shown).toHaveLength(6);
    shown.forEach((read) => {
      expect(read).toMatchObject({
        failureReason: "runtime_failed",
        state: "failed",
      });
      expect(read).not.toHaveProperty("failure");
    });
    expect(unreadable).toEqual([{ id: turn.id, kind: "turn" }]);
  });

  it("reconciles failed queued work for more than eight accepted Sessions", () => {
    const ids = [
      sessionId,
      ...Array.from({ length: 11 }, (_, n) =>
        makeReadySession(database, `_${String(n)}`),
      ),
    ];
    const turns = ids.map(
      (id, n) =>
        send(database, {
          commandId: `command_failed_queue_${String(n)}`,
          expectedRevision: "3",
          sessionId: id,
        }).turn,
    );
    ids.forEach((id) => {
      database
        .prepare(
          "UPDATE sessions SET state = 'failed', revision = revision + 1 WHERE session_id = ?",
        )
        .run(id);
      database
        .prepare(
          "UPDATE aggregate_revisions SET revision = revision + 1 WHERE aggregate_type = 'session' AND aggregate_id = ?",
        )
        .run(id);
    });
    expect(reconcileInFlightTurns(database, "2026-08-10T08:00:07.000Z")).toBe(
      12,
    );
    expect(turns.map((turn) => showTurn(database, turn.id).turn.state)).toEqual(
      Array.from({ length: 12 }, () => "failed"),
    );
    expect(reconcileInFlightTurns(database, "2026-08-10T08:00:08.000Z")).toBe(
      0,
    );
  });

  it("fails in-flight work to an explicit unknown outcome during restart reconciliation", () => {
    const turn = send(database, {
      commandId: "command_turn_restart",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_restart", turnId: turn.id },
      "2026-08-10T08:00:06.000Z",
    );

    expect(reconcileInFlightTurns(database, "2026-08-10T08:00:07.000Z")).toBe(
      1,
    );
    expect(showTurn(database, turn.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(reconcileInFlightTurns(database, "2026-08-10T08:00:08.000Z")).toBe(
      0,
    );
  });

  it("terminalizes active and queued work after the runtime fails", () => {
    const active = send(database, {
      commandId: "command_turn_runtime_active",
      expectedRevision: "3",
      sessionId,
    }).turn;
    const queued = send(database, {
      commandId: "command_turn_runtime_queued",
      expectedRevision: "4",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_failed", turnId: active.id },
      "2026-08-10T08:00:06.000Z",
    );
    failSessionActivation(
      database,
      { reason: "runtime_exited", sessionId },
      "2026-08-10T08:00:07.000Z",
    );

    expect(
      failPendingSessionTurns(database, sessionId, "2026-08-10T08:00:08.000Z"),
    ).toBe(2);
    expect(showTurn(database, active.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "runtime_failed",
      state: "failed",
    });
  });

  it("records repository recovery failure without claiming queued work", () => {
    const dispatching = send(database, {
      commandId: "command_turn_repository_dispatching",
      expectedRevision: "3",
      sessionId,
    }).turn;
    const queued = send(database, {
      commandId: "command_turn_repository_queued",
      expectedRevision: "4",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");

    expect(
      failPendingSessionTurnsForRepositoryChange(
        database,
        sessionId,
        "2026-08-10T08:00:06.000Z",
      ),
    ).toBe(2);
    expect(showTurn(database, dispatching.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "repository_changed",
      state: "failed",
    });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "6",
        limit: 8,
        sessionId,
      }).items.map(({ eventType, payload }) => ({ eventType, payload })),
    ).toEqual([
      {
        eventType: "turn.failed",
        payload: {
          reason: "runtime_exited",
          state: "outcome-unknown",
          turnId: dispatching.id,
        },
      },
      {
        eventType: "turn.failed",
        payload: {
          reason: "repository_changed",
          state: "failed",
          turnId: queued.id,
        },
      },
    ]);
  });

  it("recovers queued work left behind by a failed session", () => {
    const queued = send(database, {
      commandId: "command_turn_failed_session_recovery",
      expectedRevision: "3",
      sessionId,
    }).turn;
    failSessionActivation(
      database,
      { reason: "runtime_exited", sessionId },
      "2026-08-10T08:00:05.000Z",
    );

    expect(reconcileInFlightTurns(database, "2026-08-10T08:00:06.000Z")).toBe(
      1,
    );
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "runtime_failed",
      state: "failed",
    });
  });

  it("rolls back turn, receipt, event, and session revision together", () => {
    database.exec(`CREATE TRIGGER reject_turn_event
      BEFORE INSERT ON domain_events
      WHEN NEW.event_type = 'turn.queued'
      BEGIN
        SELECT RAISE(ABORT, 'turn event rejected by test');
      END`);
    expect(() =>
      send(database, {
        commandId: "command_turn_rollback",
        expectedRevision: "3",
        sessionId,
      }),
    ).toThrow();
    expect(
      database.prepare("SELECT count(*) AS value FROM session_turns").get(),
    ).toEqual({ value: 0 });
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM command_receipts WHERE method = 'turn.send'",
        )
        .get(),
    ).toEqual({ value: 0 });
    expect(
      database
        .prepare("SELECT revision FROM sessions WHERE session_id = ?")
        .get(sessionId),
    ).toEqual({ revision: 3 });
    database.exec("DROP TRIGGER reject_turn_event");
    expect(
      send(database, {
        commandId: "command_turn_rollback",
        expectedRevision: "3",
        sessionId,
      }),
    ).toMatchObject({ delivery: "new" });
  });

  it("fails closed on semantically corrupt persisted turn data", () => {
    const turn = send(database, {
      commandId: "command_turn_corrupt",
      expectedRevision: "3",
      sessionId,
    }).turn;
    database
      .prepare("UPDATE session_turns SET created_at = ? WHERE turn_id = ?")
      .run("not-an-instant", turn.id);
    expect(() => showTurn(database, turn.id)).toThrow(NodeRuntimeError);
    try {
      showTurn(database, turn.id);
    } catch (error) {
      expect(error).toMatchObject({ code: "storage_corrupt" });
    }
  });
});

describe("turn queue and cancel storage", () => {
  let database: DatabaseSync;
  let sessionId: string;
  let commands = 0;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  const queueTurn = (text = "Next prompt") => {
    commands += 1;
    const parameters = {
      commandId: `command_queue_${String(commands)}`,
      expectedRevision: readSession(database, sessionId).revision,
      input: { text, type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
      "2026-08-10T08:00:04.000Z",
    ).turn;
  };

  const runFirst = (runtimeTurnId = "runtime_turn_first") => {
    const claimed = claimNextQueuedTurn(
      database,
      sessionId,
      "2026-08-10T08:00:05.000Z",
    );
    if (claimed === undefined) throw new Error("no queued turn");
    markTurnRunning(
      database,
      { runtimeTurnId, turnId: claimed.id },
      "2026-08-10T08:00:06.000Z",
    );
    return claimed.id;
  };

  const cancel = (
    turn: { id: string; revision: string },
    commandId: string,
    connection: DatabaseSync = database,
  ) => {
    const parameters = {
      commandId,
      expectedRevision: turn.revision,
      turnId: turn.id,
    } as const;
    return cancelQueuedTurn(
      connection,
      {
        actorId,
        parameters,
        requestDigest: turnCancelRequestDigest(parameters),
      },
      "2026-08-10T08:00:07.000Z",
    );
  };

  /**
   * The dispatch barrier. The returned connection runs `before` once, right
   * before it opens its first write transaction: the instant a read taken
   * earlier could go stale. No clock decides the order.
   */
  const racing = (before: () => void): DatabaseSync => {
    let pending = true;
    return new Proxy(database, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (property !== "exec") return value.bind(target);
        return (sql: string): void => {
          if (pending && sql === "BEGIN IMMEDIATE") {
            pending = false;
            before();
          }
          target.exec(sql);
        };
      },
    });
  };

  const dispatch = () =>
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");

  const turnEventTypes = () =>
    listSessionEvents(database, {
      afterSessionCursor: "3",
      limit: 8,
      sessionId,
    }).items.map(({ eventType }) => eventType);

  it("refuses a send past the cap with the typed turn_queue_full and queues nothing", () => {
    Array.from({ length: MAX_SESSION_PENDING_TURNS }, (_, index) =>
      queueTurn(`Prompt ${String(index)}`),
    );
    expect(() => queueTurn("One too many")).toThrow(
      expect.objectContaining({ code: "turn_queue_full", retryable: false }),
    );
    expect(readTurnQueue(database, sessionId).queue).toHaveLength(
      MAX_SESSION_PENDING_TURNS,
    );
  });

  it("lists the running turn and the queued turns in send order with bounded previews", () => {
    const first = queueTurn("First");
    const second = queueTurn("Second");
    const long = queueTurn("€".repeat(100));
    expect(runFirst()).toBe(first.id);
    const listed = readTurnQueue(database, sessionId);
    expect(listed.activeTurn).toMatchObject({ id: first.id, state: "running" });
    expect(listed.queue.map((entry) => [entry.id, entry.position])).toEqual([
      [second.id, 1],
      [long.id, 2],
    ]);
    expect(listed.queue[0]).toMatchObject({
      createdAt: second.createdAt,
      inputPreview: "Second",
      revision: "1",
    });
    expect(
      new TextEncoder().encode(listed.queue[1]?.inputPreview).byteLength,
    ).toBeLessThanOrEqual(MAX_TURN_QUEUE_PREVIEW_BYTES);
    expect(listed.queue[1]?.inputPreview).toBe("€".repeat(53));
    expect(() => readTurnQueue(database, "session_missing")).toThrow(
      expect.objectContaining({ code: "resource_not_found" }),
    );
  });

  it("keeps the latest turn on the one that ran when a later turn is cancelled", () => {
    const first = queueTurn("Ran");
    expect(runFirst()).toBe(first.id);
    const waiting = queueTurn("Withdrawn");
    cancel(waiting, "command_cancel_latest_running");
    expect(showSession(database, sessionId).session.latestTurnId).toBe(
      first.id,
    );
    completeTurn(
      database,
      { responseText: "Done", turnId: first.id },
      "2026-08-10T08:00:08.000Z",
    );
    const next = queueTurn("Also withdrawn");
    cancel(next, "command_cancel_latest_completed");
    expect(showSession(database, sessionId).session.latestTurnId).toBe(
      first.id,
    );
  });

  it("names no latest turn when the only turn was cancelled before it ran", () => {
    const waiting = queueTurn("Withdrawn");
    cancel(waiting, "command_cancel_latest_none");
    expect(
      showSession(database, sessionId).session.latestTurnId,
    ).toBeUndefined();
  });

  it("cancels a queued turn once, replays the same command and leaves the running turn alone", () => {
    const running = queueTurn("Running");
    const waiting = queueTurn("Waiting");
    const behind = queueTurn("Behind");
    runFirst();
    const cancelled = cancel(waiting, "command_cancel_waiting");
    expect(cancelled).toMatchObject({
      delivery: "new",
      method: "turn.cancel",
      turn: { failureReason: "turn_rejected", id: waiting.id, state: "failed" },
    });
    const replayed = cancel(waiting, "command_cancel_waiting");
    expect(replayed).toMatchObject({ delivery: "duplicate" });
    expect(replayed.receipt.receiptId).toBe(cancelled.receipt.receiptId);
    expect(
      readTurnQueue(database, sessionId).queue.map((entry) => entry.id),
    ).toEqual([behind.id]);
    expect(showTurn(database, running.id).turn.state).toBe("running");
    expect(() => cancel(waiting, "command_cancel_again")).toThrow(
      expect.objectContaining({ code: "turn_not_queued" }),
    );
  });

  it("reports a turn that already left the queue as already dispatched, with a receipt a replay returns", () => {
    const first = queueTurn("First");
    const second = queueTurn("Second");
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    const dispatching = cancel(first, "command_cancel_dispatching");
    expect(dispatching).toMatchObject({
      delivery: "new",
      method: "turn.cancel",
      outcome: "already_dispatched",
      turn: { id: first.id, state: "dispatching" },
    });
    const replayed = cancel(first, "command_cancel_dispatching");
    expect(replayed).toMatchObject({
      delivery: "duplicate",
      outcome: "already_dispatched",
    });
    expect(replayed.receipt.receiptId).toBe(dispatching.receipt.receiptId);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_lost", turnId: first.id },
      "2026-08-10T08:00:06.000Z",
    );
    // At the turn's current revision, so its state decides the outcome.
    expect(
      cancel(
        { id: first.id, revision: showTurn(database, first.id).turn.revision },
        "command_cancel_running",
      ),
    ).toMatchObject({
      outcome: "already_dispatched",
      turn: { state: "running" },
    });
    completeTurn(
      database,
      { responseText: "Done", turnId: first.id },
      "2026-08-10T08:00:08.000Z",
    );
    expect(cancel(first, "command_cancel_completed")).toMatchObject({
      outcome: "already_dispatched",
      turn: { state: "completed" },
    });
    expect(
      readTurnQueue(database, sessionId).queue.map((entry) => entry.id),
    ).toEqual([second.id]);
    expect(() =>
      cancel({ id: second.id, revision: "9" }, "command_cancel_stale"),
    ).toThrow(
      expect.objectContaining({ code: "storage_conflict", retryable: true }),
    );
    expect(showTurn(database, second.id).turn.state).toBe("queued");
  });

  it("refuses an unknown turn and a command id reused for another turn", () => {
    expect(() =>
      cancel({ id: "turn_missing", revision: "1" }, "command_cancel_unknown"),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    const bound = queueTurn("Bound");
    const other = queueTurn("Other");
    cancel(bound, "command_cancel_reused");
    expect(() => cancel(other, "command_cancel_reused")).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
    expect(showTurn(database, other.id).turn.state).toBe("queued");
  });

  it("replays a receipt written before the outcome existed as a cancel that won", () => {
    const waiting = queueTurn("Withdrawn");
    cancel(waiting, "command_cancel_legacy");
    database
      .prepare(
        "UPDATE command_receipts SET result_json = ? WHERE command_id = ?",
      )
      .run(JSON.stringify({ turnId: waiting.id }), "command_cancel_legacy");
    expect(cancel(waiting, "command_cancel_legacy")).toMatchObject({
      delivery: "duplicate",
      outcome: "cancelled",
    });
  });

  describe("racing a dispatch", () => {
    it("loses to a dispatch that commits first: already dispatched, the turn starts once", () => {
      const waiting = queueTurn("Racing");
      const lost = cancel(
        waiting,
        "command_cancel_race_lost",
        racing(dispatch),
      );
      expect(lost).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: waiting.id, state: "dispatching" },
      });
      expect(turnEventTypes()).toEqual(["turn.queued", "turn.dispatching"]);
      expect(dispatch()).toBeUndefined();
    });

    it("wins against a dispatch that read the queue first: the cancelled turn never starts", () => {
      const waiting = queueTurn("Racing");
      expect(() =>
        claimNextQueuedTurn(
          racing(() => cancel(waiting, "command_cancel_race_won")),
          sessionId,
          "2026-08-10T08:00:05.000Z",
        ),
      ).toThrow(
        expect.objectContaining({ code: "storage_conflict", retryable: true }),
      );
      expect(showTurn(database, waiting.id).turn).toMatchObject({
        failureReason: "turn_rejected",
        state: "failed",
      });
      expect(turnEventTypes()).toEqual(["turn.queued", "turn.failed"]);
      expect(dispatch()).toBeUndefined();
    });

    it("lets a cancel that won replay as won once the dispatcher moves on to the next turn", () => {
      const first = queueTurn("Withdrawn");
      const second = queueTurn("Next");
      cancel(first, "command_cancel_race_replay");
      expect(dispatch()?.id).toBe(second.id);
      expect(cancel(first, "command_cancel_race_replay")).toMatchObject({
        delivery: "duplicate",
        outcome: "cancelled",
        turn: { id: first.id, state: "failed" },
      });
    });
  });

  it("keeps queued turns queued, in send order, when restart reconciliation fails the running turn", () => {
    const running = queueTurn("Running");
    const second = queueTurn("Second");
    const third = queueTurn("Third");
    runFirst();
    expect(reconcileInFlightTurns(database, "2026-08-10T08:00:08.000Z")).toBe(
      1,
    );
    expect(showTurn(database, running.id).turn.state).toBe("outcome-unknown");
    expect(
      readTurnQueue(database, sessionId).queue.map((entry) => entry.id),
    ).toEqual([second.id, third.id]);
    expect(
      claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:09.000Z")?.id,
    ).toBe(second.id);
  });
});
