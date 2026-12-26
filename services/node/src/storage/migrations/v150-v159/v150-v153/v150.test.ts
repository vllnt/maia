import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-12-08T12:00:00.000Z";

describe("Session triage", () => {
  it("reads every existing Session as of the upgrade, so none turns unread", () => {
    using database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 149, now);
    seedSessionTestWorkspace(database, {
      projectId: "project_x",
      revision: 1n,
      workspaceId: "workspace_x",
    });
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
          runtime, profile, state, revision, created_at, updated_at)
        VALUES ('session_x', 'workspace_x', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(now, now);

    applyMigrations(database, 150, now);
    const row = database
      .prepare(
        `SELECT actor_id AS actorId, session_id AS sessionId,
          read_at > ? AS readAfter, snoozed_until IS NULL AS awake
        FROM session_triage`,
      )
      .get("2026-01-01T00:00:00.000Z");
    expect(row).toEqual({
      actorId: "actor_local_user",
      awake: 1,
      readAfter: 1,
      sessionId: "session_x",
    });
    const halfSnoozed = () => {
      database.exec(`UPDATE session_triage SET snoozed_until = '${now}'`);
    };
    expect(halfSnoozed).toThrow(/CHECK constraint/u);
  });
});
