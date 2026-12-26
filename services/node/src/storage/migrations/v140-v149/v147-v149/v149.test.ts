import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

describe("migration 149 Session background marks", () => {
  it("keeps one mark per Session and job, for an existing Session only", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    const now = "2026-12-07T12:00:00.000Z";
    applyMigrations(database, 148, now);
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
    applyMigrations(database, 149, now);
    const mark = database.prepare(
      `INSERT INTO session_background_marks(session_id, job_id, command_id, marked_at)
       VALUES (?, 'job_01', 'command_01', ?)`,
    );
    mark.run("session_x", now);
    expect(() => mark.run("session_x", now)).toThrow(/UNIQUE constraint/u);
    expect(() => mark.run("session_missing", now)).toThrow(
      /FOREIGN KEY constraint/u,
    );
    expect(
      database
        .prepare("SELECT job_id AS jobId FROM session_background_marks")
        .all(),
    ).toEqual([{ jobId: "job_01" }]);
    database.close();
  });
});
