import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { markSessionActivity } from "../session/activity/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";
import {
  insertSession,
  setSessionState,
} from "../testing/port-lease-database.js";

import { appendEvent } from "./append.js";
import { makeJournalReader } from "./reader.js";

const at = "2026-10-30T10:00:00.250Z";

const openJournal = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at);
  return database;
};

describe("journal reader", () => {
  it("returns Session activity and status changes and no internal kind", async () => {
    const database = openJournal();
    insertSession(database, "session_a");
    inImmediateTransaction(database, () => {
      setSessionState(database, "session_a", "stopped");
      markSessionActivity(database, "session_a", at);
    });
    appendEvent(database, {
      aggregateId: "session_a",
      aggregateSequence: 99n,
      aggregateType: "session",
      kind: "session.stopped",
      payloadJson: "{}",
      recordedAt: at,
      version: 1,
    });
    const reader = makeJournalReader({
      database,
      key: Effect.succeed(randomBytes(32)),
    });
    const page = await Effect.runPromise(reader.read({}));
    if (page.status !== "ok") throw new Error("The read must be a page.");
    expect(page.events.map((event) => event.kind)).toEqual([
      "session.activity.changed",
      "session.status.changed",
    ]);
    expect(page.events[0]?.payload).toEqual(
      JSON.parse('{"from":null,"to":"stopped"}'),
    );
    expect(page.events[0]?.subject).toMatchObject({
      id: "session_a",
      type: "session-activity",
    });
  });
});
