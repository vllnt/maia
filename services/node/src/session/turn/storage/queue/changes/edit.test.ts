import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../../../../testing/database/index.js";
import { makeReadySession } from "../../../../../testing/seeds/index.js";
import { claimNextQueuedTurn, completeTurn } from "../../lifecycle/index.js";
import { showTurn } from "../../record/index.js";
import { readTurnQueue } from "../index.js";
import { changedAt, queueHelpers } from "../testing/fixture.js";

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

  const { commandEvents, edit, queued, runNext, send, sessionEventTypes } =
    queueHelpers(() => ({
      database,
      sessionId,
    }));

  describe("turn.queue.edit", () => {
    it("replaces the text of a queued turn, which keeps its place", () => {
      const first = send("First").turn;
      const second = send("Second").turn;
      const third = send("Third").turn;
      const edited = edit(second, "command_edit_second", "Second, reworded");
      expect(edited).toMatchObject({
        delivery: "new",
        method: "turn.queue.edit",
        receipt: {
          commandId: "command_edit_second",
          method: "turn.queue.edit",
          target: { id: second.id, type: "turn" },
        },
        turn: {
          id: second.id,
          input: { text: "Second, reworded", type: "text" },
          revision: "2",
          state: "queued",
          updatedAt: changedAt,
        },
      });
      expect(queued()).toEqual([first.id, second.id, third.id]);
      expect(readTurnQueue(database, sessionId).queue[1]).toMatchObject({
        inputPreview: "Second, reworded",
        revision: "2",
      });
    });

    it("names the new text by its digest in the event, never as text", () => {
      const waiting = send("Waiting").turn;
      edit(waiting, "command_edit_digest", "A private rewording");
      const events = commandEvents("turn-edit", "command_edit_digest");
      expect(events).toEqual([
        expect.objectContaining({ eventType: "turn.edited" }),
      ]);
      expect(JSON.stringify(events)).not.toContain("A private rewording");
      expect(JSON.stringify(events)).toContain(
        createHash("sha256").update("A private rewording").digest("hex"),
      );
      expect(sessionEventTypes()).toEqual(["turn.queued"]);
    });

    it("replays the same command id with the same receipt and changes nothing more", () => {
      const waiting = send("Waiting").turn;
      const edited = edit(waiting, "command_edit_replay", "Reworded");
      const replayed = edit(waiting, "command_edit_replay", "Reworded");
      expect(replayed).toMatchObject({
        delivery: "duplicate",
        turn: { input: { text: "Reworded" }, revision: "2" },
      });
      expect(replayed.receipt.receiptId).toBe(edited.receipt.receiptId);
      expect(() =>
        edit(waiting, "command_edit_replay", "Another text"),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    });

    it("refuses a turn that left the queue with turn_not_queued and changes nothing", () => {
      const first = send("First").turn;
      const running = runNext();
      expect(running).toBe(first.id);
      const current = showTurn(database, first.id).turn;
      expect(() => edit(current, "command_edit_running", "Too late")).toThrow(
        expect.objectContaining({ code: "turn_not_queued", retryable: false }),
      );
      expect(showTurn(database, first.id).turn).toEqual(current);
      expect(commandEvents("turn-edit", "command_edit_running")).toEqual([]);
      completeTurn(
        database,
        { responseText: "Done", turnId: first.id },
        "2026-11-28T09:00:08.000Z",
      );
      expect(() =>
        edit(
          showTurn(database, first.id).turn,
          "command_edit_sent",
          "Too late",
        ),
      ).toThrow(expect.objectContaining({ code: "turn_not_queued" }));
      expect(showTurn(database, first.id).turn.input.text).toBe("First");
    });

    it("refuses a stale revision as a retryable conflict and an unknown turn", () => {
      const waiting = send("Waiting").turn;
      edit(waiting, "command_edit_first", "Reworded");
      expect(() => edit(waiting, "command_edit_stale", "Again")).toThrow(
        expect.objectContaining({ code: "storage_conflict", retryable: true }),
      );
      expect(showTurn(database, waiting.id).turn.input.text).toBe("Reworded");
      expect(() =>
        edit({ id: "turn_missing", revision: "1" }, "command_edit_none", "x"),
      ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    });

    it("runs the edited text when the turn is dispatched", () => {
      const waiting = send("Waiting").turn;
      edit(waiting, "command_edit_then_run", "The text that runs");
      const claimed = claimNextQueuedTurn(
        database,
        sessionId,
        "2026-11-28T09:00:05.000Z",
      );
      expect(claimed).toMatchObject({ id: waiting.id });
      expect(showTurn(database, waiting.id).turn.input.text).toBe(
        "The text that runs",
      );
    });
  });
});
