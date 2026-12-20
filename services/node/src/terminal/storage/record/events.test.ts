import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  shadowTableWithLooseCopy,
} from "../../../testing/database.js";
import { seedRunningLiveTerminal } from "../../../testing/live-terminal.js";

import { listTerminalEvents } from "./events.js";

describe("live Terminal event reads", () => {
  it("refuses a stored output event, which no Terminal keeps", () => {
    const database = makeSessionTestDatabase();
    const terminalId = "terminal_events_output";
    seedRunningLiveTerminal(database, terminalId);
    shadowTableWithLooseCopy(database, "terminal_live_events");
    database
      .prepare(
        `INSERT INTO temp.terminal_live_events(
          terminal_id, event_cursor, generation, event_type, metadata_json,
          recorded_at
        ) VALUES (?, 1, 1, 'output', '{}', '2026-08-12T01:00:00.000Z')`,
      )
      .run(terminalId);
    let failure: unknown;
    try {
      listTerminalEvents(database, {
        afterTerminalCursor: "0",
        limit: 10,
        terminalId,
      });
    } catch (error) {
      failure = error;
    }
    // The stored row fails first and names its column; the page schema fails
    // later and names the event field.
    expect(failure).toBeInstanceOf(Schema.SchemaError);
    expect(String(failure)).toContain("eventType");
    database.close();
  });
});
