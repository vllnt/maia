import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../schema/index.js";

const now = "2026-12-07T12:00:00.000Z";

describe("editable Session tool selections", () => {
  it("preserves a stored selection and makes it editable on upgrade", () => {
    using database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 145, now);
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
          runtime, profile, state, revision, created_at, updated_at)
        VALUES ('session_x', 'workspace_x', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(now, now);
    database.exec(`INSERT INTO session_tool_selections(session_id, tools_json)
      VALUES ('session_x', '["board"]')`);
    const change = () => {
      database.exec(`UPDATE session_tool_selections SET tools_json = '["inbox"]'
        WHERE session_id = 'session_x'`);
    };
    expect(change).toThrow(/keeps the tool selection/u);

    applyMigrations(database, LATEST_SCHEMA_VERSION, now);
    expect(
      database
        .prepare("SELECT tools_json AS tools FROM session_tool_selections")
        .get(),
    ).toEqual({ tools: '["board"]' });
    expect(change).not.toThrow();
    expect(
      database
        .prepare(
          `SELECT tool_selection_revision AS revision,
            in_flight_tool_selection_json IS NULL AS noSnapshot FROM sessions`,
        )
        .get(),
    ).toEqual({ noSnapshot: 1, revision: 0 });
  });
});
