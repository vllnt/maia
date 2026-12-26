import assert from "node:assert/strict";

import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
} from "../../testing/database/index.js";
import {
  createFixtureRun,
  createFixtureTerminal,
} from "../testing/orchestration-fixture.js";

import { listOrchestrationRuns } from "./runs.js";

describe("local-v1 orchestration storage", () => {
  let database = makeSessionTestDatabase();
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    terminalId = createFixtureTerminal(database);
  });

  afterEach(() => {
    database.close();
  });

  const createRun = (commandId = "command_run_01") =>
    createFixtureRun(database, terminalId, commandId);

  test("lists workspace Runs by sequence and fails closed for an unknown workspace", () => {
    const first = createRun("command_run_list_01");
    const second = createRun("command_run_list_02");
    const third = createRun("command_run_list_03");
    const emptyWorkspace = "workspace_list_empty";
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: emptyWorkspace,
    });
    const empty = listOrchestrationRuns(database, {
      afterCursor: "0",
      limit: 2,
      workspaceId: emptyWorkspace,
    });
    assert.equal(empty.items.length, 0);
    assert.equal(empty.nextCursor, undefined);
    const firstPage = listOrchestrationRuns(database, {
      afterCursor: "0",
      limit: 2,
      workspaceId: "workspace_01",
    });
    assert.deepEqual(
      firstPage.items.map((run) => run.id),
      [first.aggregate.run.id, second.aggregate.run.id],
    );
    assert.equal(typeof firstPage.nextCursor, "string");
    const secondPage = listOrchestrationRuns(database, {
      afterCursor: firstPage.nextCursor ?? "0",
      limit: 2,
      workspaceId: "workspace_01",
    });
    assert.deepEqual(
      secondPage.items.map((run) => run.id),
      [third.aggregate.run.id],
    );
    assert.equal(secondPage.nextCursor, undefined);
    assert.equal(
      secondPage.items.every((run) => run.workspaceId === "workspace_01"),
      true,
    );
    assert.throws(
      () =>
        listOrchestrationRuns(database, {
          afterCursor: "0",
          limit: 2,
          workspaceId: "workspace_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
  });
});
