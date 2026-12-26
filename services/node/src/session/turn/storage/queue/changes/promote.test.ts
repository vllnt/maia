import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../../../../testing/database/index.js";
import { makeReadySession } from "../../../../../testing/seeds/index.js";
import { readSession } from "../../../../storage/record/index.js";
import {
  claimNextQueuedTurn,
  completeTurn,
  markTurnRunning,
} from "../../lifecycle/index.js";
import { showTurn, turnCancelRequestDigest } from "../../record/index.js";
import { actorId, changedAt, queueHelpers } from "../testing/fixture.js";

import { cancelQueuedTurn } from "./cancel.js";

describe("delivery mode, promote and edit storage", () => {
  let database: DatabaseSync;
  let sessionId: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  const { commandEvents, promote, queued, runNext, send, sessionEventTypes } =
    queueHelpers(() => ({
      database,
      sessionId,
    }));

  describe("turn.queue.promote", () => {
    it("puts the promoted turn before the remaining queue, which keeps its order", () => {
      const first = send("First").turn;
      const second = send("Second").turn;
      const third = send("Third").turn;
      const fourth = send("Fourth").turn;
      const promoted = promote(third, "command_promote_third");
      expect(promoted.interruptAt).toBeUndefined();
      expect(promoted.result).toMatchObject({
        delivery: "new",
        method: "turn.queue.promote",
        outcome: "promoted",
        receipt: {
          commandId: "command_promote_third",
          method: "turn.queue.promote",
          target: { id: third.id, type: "turn" },
        },
        turn: { id: third.id, revision: "2", state: "queued" },
      });
      expect(promoted.result.path).toBeUndefined();
      expect(queued()).toEqual([third.id, first.id, second.id, fourth.id]);
      expect(commandEvents("turn-promote", "command_promote_third")).toEqual([
        expect.objectContaining({
          commandId: "command_promote_third",
          eventType: "turn.promoted",
        }),
      ]);
    });

    it("writes no Session event and leaves the Session revision", () => {
      send("First");
      const second = send("Second").turn;
      const before = readSession(database, sessionId).revision;
      promote(second, "command_promote_quiet");
      expect(readSession(database, sessionId).revision).toBe(before);
      expect(sessionEventTypes()).toEqual(["turn.queued", "turn.queued"]);
    });

    it("goes before the remaining queue during an active turn and names the turn to interrupt", () => {
      send("Running");
      const second = send("Second").turn;
      const third = send("Third").turn;
      const running = runNext();
      const sessionRevision = readSession(database, sessionId).revision;
      const promoted = promote(third, "command_promote_active", {
        interruptRunning: true,
      });
      expect(promoted).toMatchObject({
        interruptAt: sessionRevision,
        result: {
          outcome: "promoted",
          path: "interrupt-restart",
          sourceTurnId: running,
          turn: { id: third.id, state: "queued" },
        },
      });
      expect(queued()).toEqual([third.id, second.id]);
      expect(showTurn(database, running).turn.state).toBe("running");
      const replayed = promote(third, "command_promote_active", {
        interruptRunning: true,
      });
      expect(replayed).toMatchObject({
        interruptAt: sessionRevision,
        result: {
          delivery: "duplicate",
          path: "interrupt-restart",
          sourceTurnId: running,
        },
      });
      expect(replayed.result.receipt.receiptId).toBe(
        promoted.result.receipt.receiptId,
      );
      expect(queued()).toEqual([third.id, second.id]);
    });

    it("reports a turn that left the queue as already dispatched, with a receipt a replay returns", () => {
      const first = send("First").turn;
      const second = send("Second").turn;
      claimNextQueuedTurn(database, sessionId, "2026-11-28T09:00:05.000Z");
      const lost = promote(first, "command_promote_lost", {
        interruptRunning: true,
      });
      expect(lost.interruptAt).toBeUndefined();
      expect(lost.result).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: first.id, state: "dispatching" },
      });
      expect(lost.result.path).toBeUndefined();
      const replayed = promote(first, "command_promote_lost");
      expect(replayed.result).toMatchObject({
        delivery: "duplicate",
        outcome: "already_dispatched",
      });
      expect(replayed.result.receipt.receiptId).toBe(
        lost.result.receipt.receiptId,
      );
      expect(commandEvents("turn-promote", "command_promote_lost")).toEqual([
        expect.objectContaining({ eventType: "turn.promote.lost" }),
      ]);
      markTurnRunning(
        database,
        { runtimeTurnId: "runtime_first", turnId: first.id },
        "2026-11-28T09:00:06.000Z",
      );
      completeTurn(
        database,
        { responseText: "Done", turnId: first.id },
        "2026-11-28T09:00:08.000Z",
      );
      expect(promote(first, "command_promote_sent").result).toMatchObject({
        outcome: "already_dispatched",
        turn: { state: "completed" },
      });
      expect(queued()).toEqual([second.id]);
    });

    it("refuses a cancelled turn, a stale revision, an unknown turn and a reused command id", () => {
      const first = send("First").turn;
      const second = send("Second").turn;
      const third = send("Third").turn;
      const parameters = {
        commandId: "command_cancel_third",
        expectedRevision: third.revision,
        turnId: third.id,
      } as const;
      cancelQueuedTurn(
        database,
        {
          actorId,
          parameters,
          requestDigest: turnCancelRequestDigest(parameters),
        },
        changedAt,
      );
      expect(() => promote(third, "command_promote_cancelled")).toThrow(
        expect.objectContaining({ code: "turn_not_queued", retryable: false }),
      );
      expect(() =>
        promote({ id: second.id, revision: "9" }, "command_promote_stale"),
      ).toThrow(
        expect.objectContaining({ code: "storage_conflict", retryable: true }),
      );
      expect(() =>
        promote({ id: "turn_missing", revision: "1" }, "command_promote_none"),
      ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
      promote(second, "command_promote_reused");
      expect(() => promote(first, "command_promote_reused")).toThrow(
        expect.objectContaining({ code: "storage_conflict" }),
      );
      expect(queued()).toEqual([second.id, first.id]);
    });

    it("takes the revision a promote left, so a second promote needs a fresh read", () => {
      const first = send("First").turn;
      const second = send("Second").turn;
      promote(second, "command_promote_once");
      expect(() => promote(second, "command_promote_twice")).toThrow(
        expect.objectContaining({ code: "storage_conflict", retryable: true }),
      );
      const current = showTurn(database, second.id).turn;
      expect(promote(current, "command_promote_twice").result).toMatchObject({
        outcome: "promoted",
        turn: { revision: "3" },
      });
      expect(queued()).toEqual([second.id, first.id]);
    });
  });
});
