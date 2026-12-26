import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../../../testing/database/index.js";
import { makeReadySession } from "../../../../testing/seeds/index.js";
import { readSession } from "../../../storage/record/index.js";
import { completeTurn } from "../lifecycle/index.js";
import { turnSendRequestDigest } from "../record/index.js";

import { readTurnQueue } from "./queue.js";
import { sendTurn } from "./send.js";
import { actorId, queueHelpers, sentAt } from "./testing/fixture.js";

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

  const { queued, runNext, send, sessionEventTypes } = queueHelpers(() => ({
    database,
    sessionId,
  }));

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
});
