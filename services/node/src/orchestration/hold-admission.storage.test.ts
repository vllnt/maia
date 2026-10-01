import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../runtime/errors.js";
import { makeSessionTestDatabase } from "../session/storage/testing/database.js";
import { createTerminal } from "../terminal/storage/create.js";
import { terminalCreateRequestDigest } from "../terminal/storage/request-digest.js";

import { createOrchestrationRun } from "./storage.js";

const actorId = "actor_local_user";
const recordedAt = "2026-08-11T20:00:00.000Z";
const holdId = `hold_${"e".repeat(32)}`;

describe("Run dispatch admission under an emergency hold", () => {
  let database: DatabaseSync;
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    const parameters = {
      commandId: "command_terminal_hold",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    terminalId = createTerminal(
      database,
      {
        actorId,
        parameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(parameters),
      },
      recordedAt,
    ).terminal.id;
  });

  afterEach(() => {
    database.close();
  });

  const createRun = (commandId: string) => {
    const parameters = {
      commandId,
      expectedRevision: "0" as const,
      graph: {
        dispatchTaskKey: "leaf",
        rootTaskKey: "root",
        tasks: [
          { clientKey: "root", dependsOn: ["leaf"], objective: "root" },
          { clientKey: "leaf", dependsOn: [], objective: "leaf" },
        ],
      },
      terminalId,
      workspaceId: "workspace_01",
    };
    return createOrchestrationRun(
      database,
      {
        actorId,
        parameters,
        requestDigest: createHash("sha256")
          .update(JSON.stringify(parameters))
          .digest("hex"),
      },
      recordedAt,
    );
  };

  test("rejects a Run dispatch on a held Project and admits it after release", () => {
    database.exec(`
      INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
      VALUES ('${holdId}', 'Drill', 'keep', 'active', 1, '${recordedAt}', '${recordedAt}');
      INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
      VALUES ('${holdId}', 'project', 'project_01', 0);
    `);
    assert.throws(
      () => createRun("command_run_held"),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "held" &&
        error.message.includes(holdId),
    );
    assert.deepEqual(
      {
        ...database
          .prepare("SELECT count(*) AS value FROM orchestration_runs")
          .get(),
      },
      { value: 0 },
    );
    database.exec(
      `UPDATE holds SET state = 'released', revision = 2 WHERE hold_id = '${holdId}'`,
    );
    assert.equal(createRun("command_run_released").delivery, "new");
  });
});
