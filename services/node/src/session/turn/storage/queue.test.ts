import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listAggregateEvents } from "../../../events/index.js";
import { makeSessionTestDatabase } from "../../../testing/database.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import { listSessionEvents } from "../../storage/index.js";
import { readSession } from "../../storage/record/index.js";

import { checkTurnText } from "./checked-text.js";
import {
  claimNextQueuedTurn,
  completeTurn,
  markTurnRunning,
} from "./lifecycle.js";
import { showTurn } from "./queries.js";
import {
  cancelQueuedTurn,
  editQueuedTurn,
  promoteQueuedTurn,
  readTurnQueue,
} from "./queue.js";
import {
  turnCancelRequestDigest,
  turnQueueEditRequestDigest,
  turnQueuePromoteRequestDigest,
  turnSendRequestDigest,
} from "./request-digest.js";
import { sendTurn } from "./send.js";

const actorId = "actor_local_user";
const sentAt = "2026-11-28T09:00:04.000Z";
const changedAt = "2026-11-28T09:00:07.000Z";

type Named = { readonly id: string; readonly revision: string };

describe("delivery mode, promote and edit storage", () => {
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

  const send = (
    text: string,
    options: {
      readonly commandId?: string;
      readonly delivery?: "now" | "queue";
      readonly expectedRevision?: string;
      readonly interruptRunning?: boolean;
    } = {},
  ) => {
    commands += 1;
    const parameters = {
      commandId: options.commandId ?? `command_send_${String(commands)}`,
      ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
      expectedRevision:
        options.expectedRevision ?? readSession(database, sessionId).revision,
      input: { text, type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      {
        actorId,
        ...(options.interruptRunning === undefined
          ? {}
          : { interruptRunning: options.interruptRunning }),
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      sentAt,
    );
  };

  const runNext = (): string => {
    const claimed = claimNextQueuedTurn(
      database,
      sessionId,
      "2026-11-28T09:00:05.000Z",
    );
    if (claimed === undefined) throw new Error("no queued turn");
    markTurnRunning(
      database,
      { runtimeTurnId: `runtime_${claimed.id}`, turnId: claimed.id },
      "2026-11-28T09:00:06.000Z",
    );
    return claimed.id;
  };

  const promote = (
    turn: Named,
    commandId: string,
    place: {
      readonly interruptRunning?: boolean;
      readonly steeredTurnId?: string;
    } = {},
  ) => {
    const parameters = {
      commandId,
      expectedRevision: turn.revision,
      turnId: turn.id,
    } as const;
    return promoteQueuedTurn(
      database,
      {
        actorId,
        ...place,
        parameters,
        requestDigest: turnQueuePromoteRequestDigest(parameters),
      },
      changedAt,
    );
  };

  const edit = (turn: Named, commandId: string, text: string) => {
    const checked = checkTurnText(undefined, undefined, text);
    if (typeof checked !== "string") throw checked;
    const parameters = {
      commandId,
      expectedRevision: turn.revision,
      input: { text: checked, type: "text" },
      turnId: turn.id,
    } as const;
    return editQueuedTurn(
      database,
      {
        actorId,
        parameters,
        requestDigest: turnQueueEditRequestDigest(parameters),
      },
      changedAt,
    );
  };

  const queued = (): readonly string[] =>
    readTurnQueue(database, sessionId).queue.map(({ id }) => id);

  const commandEvents = (
    aggregateType: "turn-edit" | "turn-promote",
    commandId: string,
  ) =>
    listAggregateEvents(database, {
      afterAggregateSequence: "0",
      aggregateId: commandId,
      aggregateType,
      limit: 10,
    });

  const sessionEventTypes = (): readonly string[] =>
    listSessionEvents(database, {
      afterSessionCursor: "3",
      limit: 16,
      sessionId,
    }).items.map(({ eventType }) => eventType);

  describe("turn.send delivery", () => {
    it("keeps send order for queued sends, whether the mode is omitted or named", () => {
      const first = send("First").turn;
      const second = send("Second", { delivery: "queue" }).turn;
      const third = send("Third").turn;
      expect(queued()).toEqual([first.id, second.id, third.id]);
    });

    it("gives a queued send the digest it always had and a now send another", () => {
      const parameters = {
        commandId: "command_digest",
        expectedRevision: "3",
        input: { text: "Same text", type: "text" },
        sessionId,
      } as const;
      const legacy = createHash("sha256")
        .update(
          JSON.stringify([
            "turn.send",
            parameters.commandId,
            parameters.expectedRevision,
            "text",
            parameters.input.text,
            sessionId,
          ]),
        )
        .digest("hex");
      expect(turnSendRequestDigest(parameters)).toBe(legacy);
      expect(turnSendRequestDigest({ ...parameters, delivery: "queue" })).toBe(
        legacy,
      );
      expect(
        turnSendRequestDigest({ ...parameters, delivery: "now" }),
      ).not.toBe(legacy);
    });

    it("puts a now send first in the queue and leaves the order of the others", () => {
      const first = send("First").turn;
      const second = send("Second").turn;
      const urgent = send("Urgent", { delivery: "now" });
      expect(urgent).toMatchObject({ delivery: "new", method: "turn.send" });
      expect(urgent.path).toBeUndefined();
      expect(urgent.sourceTurnId).toBeUndefined();
      expect(queued()).toEqual([urgent.turn.id, first.id, second.id]);
      const sooner = send("Sooner", { delivery: "now" }).turn;
      expect(queued()).toEqual([
        sooner.id,
        urgent.turn.id,
        first.id,
        second.id,
      ]);
      expect(sessionEventTypes()).toEqual([
        "turn.queued",
        "turn.queued",
        "turn.queued",
        "turn.queued",
      ]);
    });

    it("starts a now send before the turns queued earlier, behind the turn that runs", () => {
      send("Running");
      const waiting = send("Waiting").turn;
      const running = runNext();
      const urgent = send("Urgent", { delivery: "now" }).turn;
      expect(readTurnQueue(database, sessionId).activeTurn?.id).toBe(running);
      expect(queued()).toEqual([urgent.id, waiting.id]);
      completeTurn(
        database,
        { responseText: "Done", turnId: running },
        "2026-11-28T09:00:08.000Z",
      );
      expect(runNext()).toBe(urgent.id);
    });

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

    it("leaves another Session's queue alone", () => {
      const other = makeReadySession(database, "_other");
      const parameters = {
        commandId: "command_send_other",
        expectedRevision: readSession(database, other).revision,
        input: { text: "Other Session", type: "text" },
        sessionId: other,
      } as const;
      const theirs = sendTurn(
        database,
        {
          actorId,
          parameters,
          requestDigest: turnSendRequestDigest(parameters),
        },
        sentAt,
      ).turn;
      const first = send("First").turn;
      const urgent = send("Urgent", { delivery: "now" }).turn;
      expect(queued()).toEqual([urgent.id, first.id]);
      expect(readTurnQueue(database, other).queue.map(({ id }) => id)).toEqual([
        theirs.id,
      ]);
    });
  });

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

    it("ends the queued turn without running it once the running turn took its text", () => {
      send("Running");
      const second = send("Second").turn;
      const third = send("Third").turn;
      const running = runNext();
      const promoted = promote(third, "command_promote_native", {
        steeredTurnId: running,
      });
      expect(promoted.interruptAt).toBeUndefined();
      expect(promoted.result).toMatchObject({
        outcome: "promoted",
        path: "native",
        sourceTurnId: running,
        turn: {
          failureReason: "turn_rejected",
          id: third.id,
          state: "failed",
        },
      });
      expect(queued()).toEqual([second.id]);
      expect(
        promote(third, "command_promote_native", { steeredTurnId: running })
          .result,
      ).toMatchObject({ delivery: "duplicate", path: "native" });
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
