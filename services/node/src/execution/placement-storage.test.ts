import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { OrchestrationRunCreateParameters } from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { createOrchestrationRun } from "../orchestration/storage.js";
import { createSession } from "../session/storage/create.js";
import { sessionCreateRequestDigest } from "../session/storage/request-digest.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../session/storage/testing/database.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/migrations.js";
import { createTerminal } from "../terminal/storage/create.js";
import { terminalCreateRequestDigest } from "../terminal/storage/request-digest.js";

import { bindExecutionInstanceForWorkspace } from "./instance-storage.js";
import {
  attemptPlacementRequestDigest,
  createAttemptPlacement,
  createSessionPlacement,
  readAttemptPlacement,
  readSessionPlacement,
  requireCurrentAttemptPlacement,
  requireCurrentSessionPlacement,
  sessionPlacementRequestDigest,
} from "./placement-storage.js";

const actorId = "actor_local_user";
const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const createPlacedSession = (database: DatabaseSync) => {
  const parameters = {
    commandId: "command_session_placement_owner",
    expectedRevision: "0",
    runtime: "codex",
    workspaceId: "workspace_01",
  } as const;
  return createSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session;
};

const createRun = (database: DatabaseSync) => {
  const terminalParameters = {
    commandId: "command_terminal_placement",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const terminal = createTerminal(
    database,
    {
      actorId,
      parameters: terminalParameters,
      platform: "darwin",
      requestDigest: terminalCreateRequestDigest(terminalParameters),
    },
    sessionTestRecordedAt,
  ).terminal;
  const parameters: OrchestrationRunCreateParameters = {
    commandId: "command_run_placement",
    expectedRevision: "0",
    graph: {
      dispatchTaskKey: "leaf",
      rootTaskKey: "root",
      tasks: [
        { clientKey: "root", dependsOn: ["leaf"], objective: "root" },
        { clientKey: "leaf", dependsOn: [], objective: "leaf" },
      ],
    },
    terminalId: terminal.id,
    workspaceId: "workspace_01",
  };
  return createOrchestrationRun(
    database,
    { actorId, parameters, requestDigest: digest(parameters) },
    sessionTestRecordedAt,
  ).aggregate;
};

const seedPlacementWorkspace = (database: DatabaseSync): string => {
  seedSessionTestPrimaryCheckout(database, {
    path: "/code/project",
    workspaceId: "workspace_01",
  });
  return bindExecutionInstanceForWorkspace(
    database,
    "workspace_01",
    sessionTestRecordedAt,
  ).id;
};

describe("initial execution placement storage", () => {
  let database: DatabaseSync;
  let instanceId: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    instanceId = seedPlacementWorkspace(database);
  });

  it("creates and exactly replays one Session placement with initial fence", () => {
    const session = createPlacedSession(database);
    const parameters = {
      commandId: "command_place_session",
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedSessionRevision: session.revision,
      expectedWorkspaceRevision: session.workspaceRevision,
      instanceId,
      sessionId: session.id,
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionPlacementRequestDigest(parameters),
    };
    const created = createSessionPlacement(
      database,
      input,
      sessionTestRecordedAt,
    );
    expect(created).toMatchObject({
      delivery: "new",
      placement: {
        authority: { status: "unavailable" },
        fencingEpoch: "1",
        lease: { status: "unavailable" },
        revision: "1",
      },
    });
    expect(
      createSessionPlacement(database, input, sessionTestRecordedAt),
    ).toEqual({ ...created, delivery: "duplicate" });
    const changed = { ...parameters, expectedSessionRevision: "2" };
    expect(() =>
      createSessionPlacement(
        database,
        {
          actorId,
          parameters: changed,
          requestDigest: sessionPlacementRequestDigest(changed),
        },
        sessionTestRecordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(readSessionPlacement(database, session.id)).toEqual(
      created.placement,
    );
    expect(
      requireCurrentSessionPlacement(database, {
        expectedFencingEpoch: "1",
        expectedRevision: "1",
        instanceId,
        sessionId: session.id,
      }),
    ).toEqual(created.placement);
    expect(() =>
      database
        .prepare(
          "UPDATE execution_placements SET fencing_epoch = 2 WHERE placement_id = ?",
        )
        .run(created.placement.id),
    ).toThrow(/immutable/u);
    expect(() =>
      requireCurrentSessionPlacement(database, {
        expectedFencingEpoch: "2",
        expectedRevision: "1",
        instanceId,
        sessionId: session.id,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(() =>
      requireCurrentSessionPlacement(database, {
        expectedFencingEpoch: "1",
        expectedRevision: "2",
        instanceId,
        sessionId: session.id,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(() =>
      requireCurrentSessionPlacement(database, {
        expectedFencingEpoch: "1",
        expectedRevision: "1",
        instanceId: "exec_wrong",
        sessionId: session.id,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    database.close();
  });

  it("rejects cross-owner reuse of the Workspace-scoped instance", () => {
    const first = createPlacedSession(database);
    const secondParameters = {
      commandId: "command_session_second",
      expectedRevision: "0",
      runtime: "codex",
      workspaceId: "workspace_01",
    } as const;
    const second = createSession(
      database,
      {
        actorId,
        parameters: secondParameters,
        requestDigest: sessionCreateRequestDigest(secondParameters),
      },
      sessionTestRecordedAt,
    ).session;
    const place = (session: typeof first, commandId: string) => {
      const parameters = {
        commandId,
        expectedFencingEpoch: "0" as const,
        expectedInstanceRevision: "1",
        expectedPlacementRevision: "0" as const,
        expectedSessionRevision: session.revision,
        expectedWorkspaceRevision: session.workspaceRevision,
        instanceId,
        sessionId: session.id,
      };
      return createSessionPlacement(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionPlacementRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      );
    };
    place(first, "command_place_first");
    expect(() => place(second, "command_place_second")).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
    const aggregate = createRun(database);
    const attemptParameters = {
      attemptId: aggregate.attempt.id,
      commandId: "command_cross_kind_attempt",
      expectedAttemptRevision: aggregate.attempt.revision,
      expectedFencingEpoch: "0" as const,
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0" as const,
      expectedWorkspaceRevision: "2",
      instanceId,
      runId: aggregate.run.id,
      taskId: aggregate.attempt.taskId,
    };
    expect(() =>
      createAttemptPlacement(
        database,
        {
          actorId,
          parameters: attemptParameters,
          requestDigest: attemptPlacementRequestDigest(attemptParameters),
        },
        sessionTestRecordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_placements")
        .get(),
    ).toEqual({ count: 1 });
    database.close();
  });

  it("preserves exact placement, receipt, event, and fence across restart", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-placement-"));
    const path = join(root, "maia.sqlite");
    try {
      const first = new DatabaseSync(path);
      configureDatabase(first);
      applyMigrations(first, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
      seedSessionTestWorkspace(first, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      const persistedInstanceId = seedPlacementWorkspace(first);
      const session = createPlacedSession(first);
      const parameters = {
        commandId: "command_restart_placement",
        expectedFencingEpoch: "0" as const,
        expectedInstanceRevision: "1",
        expectedPlacementRevision: "0" as const,
        expectedSessionRevision: session.revision,
        expectedWorkspaceRevision: session.workspaceRevision,
        instanceId: persistedInstanceId,
        sessionId: session.id,
      };
      const created = createSessionPlacement(
        first,
        {
          actorId,
          parameters,
          requestDigest: sessionPlacementRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      );
      const before = first
        .prepare(
          `SELECT receipt_id AS receiptId, event_cursor AS eventCursor
           FROM command_receipts WHERE command_id = ?`,
        )
        .get(parameters.commandId);
      first.close();
      const restarted = new DatabaseSync(path);
      configureDatabase(restarted);
      expect(readSessionPlacement(restarted, session.id)).toEqual(
        created.placement,
      );
      expect(
        restarted
          .prepare(
            `SELECT receipt_id AS receiptId, event_cursor AS eventCursor
             FROM command_receipts WHERE command_id = ?`,
          )
          .get(parameters.commandId),
      ).toEqual(before);
      expect(
        requireCurrentSessionPlacement(restarted, {
          expectedFencingEpoch: "1",
          expectedRevision: "1",
          instanceId: persistedInstanceId,
          sessionId: session.id,
        }),
      ).toEqual(created.placement);
      restarted.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("creates an Attempt placement and rejects false Run/Task correlation", () => {
    const aggregate = createRun(database);
    const parameters = {
      attemptId: aggregate.attempt.id,
      commandId: "command_place_attempt",
      expectedAttemptRevision: aggregate.attempt.revision,
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedWorkspaceRevision: "2",
      instanceId,
      runId: aggregate.run.id,
      taskId: aggregate.attempt.taskId,
    } as const;
    const result = createAttemptPlacement(
      database,
      {
        actorId,
        parameters,
        requestDigest: attemptPlacementRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    expect(readAttemptPlacement(database, aggregate.attempt.id)).toEqual(
      result.placement,
    );
    expect(
      requireCurrentAttemptPlacement(database, {
        attemptId: aggregate.attempt.id,
        expectedFencingEpoch: "1",
        expectedRevision: "1",
        instanceId,
      }),
    ).toEqual(result.placement);
    const falseParameters = {
      ...parameters,
      commandId: "command_place_false_attempt",
      taskId: aggregate.run.rootTaskId,
    };
    expect(() =>
      createAttemptPlacement(
        database,
        {
          actorId,
          parameters: falseParameters,
          requestDigest: attemptPlacementRequestDigest(falseParameters),
        },
        sessionTestRecordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    database.close();
  });
});
