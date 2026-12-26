import { describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  shadowTableWithLooseCopy,
} from "../../../testing/database/index.js";
import { seedRunningLiveTerminal } from "../../../testing/processes/index.js";

import { listTerminalEvents } from "./events.js";

describe("live Terminal event reads", () => {
  it("refuses a stored output event just past a page as corrupt storage", () => {
    const database = makeSessionTestDatabase();
    const terminalId = "terminal_events_output";
    seedRunningLiveTerminal(database, terminalId);
    shadowTableWithLooseCopy(database, "terminal_live_events");
    database
      .prepare(
        `INSERT INTO temp.terminal_live_events(
          terminal_id, event_cursor, generation, event_type, metadata_json,
          recorded_at
        ) VALUES
          (?, 1, 1, 'gap', '{}', '2026-08-12T01:00:00.000Z'),
          (?, 2, 1, 'output', '{}', '2026-08-12T01:00:01.000Z')`,
      )
      .run(terminalId, terminalId);
    try {
      // The bad row is the one read past a one-row page to see whether
      // another follows: the row decode sees it, the page schema never does.
      expect(() =>
        listTerminalEvents(database, {
          afterTerminalCursor: "0",
          limit: 1,
          terminalId,
        }),
      ).toThrow(
        expect.objectContaining({
          code: "storage_corrupt",
          message:
            "A stored row of terminal_live_events (key terminal_id, event_cursor) is malformed.",
        }),
      );
    } finally {
      database.close();
    }
  });
});
