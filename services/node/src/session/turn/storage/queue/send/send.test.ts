import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../../../../testing/database/index.js";
import { makeReadySession } from "../../../../../testing/seeds/index.js";
import { readSession } from "../../../../storage/record/index.js";
import { queueHelpers } from "../testing/fixture.js";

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

  const { queued, runNext, send } = queueHelpers(() => ({
    database,
    sessionId,
  }));

  describe("turn.send delivery", () => {
    it("names the running turn it interrupts, and replays the same receipt and path", () => {
      send("Running");
      const waiting = send("Waiting").turn;
      const running = runNext();
      const expectedRevision = readSession(database, sessionId).revision;
      const urgent = send("Urgent", {
        commandId: "command_now_interrupt",
        delivery: "now",
        expectedRevision,
        interruptRunning: true,
      });
      expect(urgent).toMatchObject({
        delivery: "new",
        path: "interrupt-restart",
        sourceTurnId: running,
        turn: { state: "queued" },
      });
      expect(queued()).toEqual([urgent.turn.id, waiting.id]);
      const replayed = send("Urgent", {
        commandId: "command_now_interrupt",
        delivery: "now",
        expectedRevision,
        interruptRunning: true,
      });
      expect(replayed).toMatchObject({
        delivery: "duplicate",
        path: "interrupt-restart",
        sourceTurnId: running,
        turn: { id: urgent.turn.id },
      });
      expect(replayed.receipt.receiptId).toBe(urgent.receipt.receiptId);
      expect(queued()).toEqual([urgent.turn.id, waiting.id]);
    });

    it("names no turn to interrupt while the Session has none running", () => {
      const urgent = send("Urgent", {
        delivery: "now",
        interruptRunning: true,
      });
      expect(urgent.path).toBeUndefined();
      expect(urgent.sourceTurnId).toBeUndefined();
      expect(queued()).toEqual([urgent.turn.id]);
    });

    it("refuses the same command id sent again with the other delivery mode", () => {
      const expectedRevision = readSession(database, sessionId).revision;
      send("Urgent", {
        commandId: "command_mode_bound",
        delivery: "now",
        expectedRevision,
      });
      expect(() =>
        send("Urgent", { commandId: "command_mode_bound", expectedRevision }),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    });
  });
});
