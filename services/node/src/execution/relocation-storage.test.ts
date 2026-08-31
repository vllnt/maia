import type { DatabaseSync } from "node:sqlite";

import { LOCAL_HOST_PROFILE_ID } from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { createSession } from "../session/storage/create.js";
import { sessionCreateRequestDigest } from "../session/storage/request-digest.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../session/storage/testing/database.js";

import { bindExecutionInstanceForWorkspace } from "./instance-storage.js";
import {
  createSessionPlacement,
  readSessionPlacement,
  sessionPlacementRequestDigest,
} from "./placement-storage.js";
import {
  applyExecutionRelocation,
  executionRelocationApplyRequestDigest,
  executionRelocationReconcileRequestDigest,
  planExecutionRelocation,
  reconcileDispatchingExecutionRelocations,
  reconcileExecutionRelocation,
  showExecutionRelocation,
} from "./relocation-storage.js";

const actorId = "actor_local_user";

const seedPlacedIdleSession = (database: DatabaseSync) => {
  seedSessionTestPrimaryCheckout(database, {
    path: "/code/project",
    workspaceId: "workspace_01",
  });
  const instance = bindExecutionInstanceForWorkspace(
    database,
    "workspace_01",
    sessionTestRecordedAt,
  );
  const sessionParameters = {
    commandId: "command_relocation_session",
    expectedRevision: "0" as const,
    runtime: "codex" as const,
    workspaceId: "workspace_01",
  };
  const session = createSession(
    database,
    {
      actorId,
      parameters: sessionParameters,
      requestDigest: sessionCreateRequestDigest(sessionParameters),
    },
    sessionTestRecordedAt,
  ).session;
  const placementParameters = {
    commandId: "command_relocation_place",
    expectedFencingEpoch: "0" as const,
    expectedInstanceRevision: instance.revision,
    expectedPlacementRevision: "0" as const,
    expectedSessionRevision: session.revision,
    expectedWorkspaceRevision: session.workspaceRevision,
    instanceId: instance.id,
    sessionId: session.id,
  };
  createSessionPlacement(
    database,
    {
      actorId,
      parameters: placementParameters,
      requestDigest: sessionPlacementRequestDigest(placementParameters),
    },
    sessionTestRecordedAt,
  );
  return { instance, session };
};

describe("W2.5 local safe-point relocation storage", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  it("plans, applies, replays, and fences an idle local-host Session", () => {
    const { instance, session } = seedPlacedIdleSession(database);
    const plan = planExecutionRelocation(database, {
      expectedFencingEpoch: "1",
      expectedPlacementRevision: "1",
      expectedSessionRevision: session.revision,
      sessionId: session.id,
      targetProfileId: LOCAL_HOST_PROFILE_ID,
    });
    expect(plan.plan).toMatchObject({
      eligible: true,
      sourceInstanceId: instance.id,
      targetProfileId: LOCAL_HOST_PROFILE_ID,
    });
    const applyParameters = {
      commandId: "command_relocation_apply",
      expectedFencingEpoch: "1",
      expectedPlacementRevision: "1",
      expectedSessionRevision: session.revision,
      planDigest: plan.plan.digest,
      planId: plan.plan.id,
      sessionId: session.id,
    };
    const applied = applyExecutionRelocation(database, {
      parameters: applyParameters,
      recordedAt: "2026-08-22T01:00:00.000Z",
      requestDigest: executionRelocationApplyRequestDigest(applyParameters),
    });
    expect(applied).toMatchObject({
      delivery: "new",
      operation: {
        phase: "completed",
        sourceInstanceId: instance.id,
        state: "succeeded",
        targetInstanceId: instance.id,
      },
    });
    expect(applied.checkpoint?.kind).toBe("local-identity");
    expect(readSessionPlacement(database, session.id)).toMatchObject({
      fencingEpoch: "2",
      instanceId: instance.id,
      revision: "2",
    });
    const replay = applyExecutionRelocation(database, {
      parameters: applyParameters,
      recordedAt: "2026-08-22T01:00:01.000Z",
      requestDigest: executionRelocationApplyRequestDigest(applyParameters),
    });
    expect(replay).toMatchObject({
      delivery: "duplicate",
      operation: { id: applied.operation.id },
    });
    expect(
      showExecutionRelocation(database, {
        relocationId: applied.operation.id,
      }).operation.state,
    ).toBe("succeeded");
  });

  it("refuses a dirty source and reconciles a prepared crash as outcome_unknown", () => {
    const { session } = seedPlacedIdleSession(database);
    database
      .prepare(
        "UPDATE workspace_checkouts SET dirty = 1 WHERE workspace_id = ?",
      )
      .run("workspace_01");
    expect(
      planExecutionRelocation(database, {
        expectedFencingEpoch: "1",
        expectedPlacementRevision: "1",
        expectedSessionRevision: session.revision,
        sessionId: session.id,
        targetProfileId: LOCAL_HOST_PROFILE_ID,
      }).plan,
    ).toMatchObject({
      blockers: ["source_dirty"],
      eligible: false,
    });
    database
      .prepare(
        "UPDATE workspace_checkouts SET dirty = 0 WHERE workspace_id = ?",
      )
      .run("workspace_01");
    const plan = planExecutionRelocation(database, {
      expectedFencingEpoch: "1",
      expectedPlacementRevision: "1",
      expectedSessionRevision: session.revision,
      sessionId: session.id,
      targetProfileId: LOCAL_HOST_PROFILE_ID,
    }).plan;
    database
      .prepare(
        `INSERT INTO execution_relocation_operations(
          relocation_id, command_id, session_id, workspace_id,
          source_instance_id, target_profile_id, plan_id, plan_digest,
          expected_session_revision, expected_placement_revision,
          expected_fencing_epoch, phase, state, cleanup_state, revision,
          created_at, updated_at
        ) VALUES (
          'relocation_crash', 'command_relocation_place', ?,
          'workspace_01', ?, 'execution_profile_local_host', ?, ?,
          1, 1, 1, 'prepared', 'prepared', 'pending', 1, ?, ?
        )`,
      )
      .run(
        session.id,
        plan.sourceInstanceId,
        plan.id,
        plan.digest,
        sessionTestRecordedAt,
        sessionTestRecordedAt,
      );
    expect(
      reconcileDispatchingExecutionRelocations(
        database,
        "2026-08-22T01:03:00.000Z",
      ),
    ).toBe(1);
    const reconcileParameters = {
      commandId: "command_relocation_reconcile",
      expectedOperationRevision: "2",
      relocationId: "relocation_crash",
    };
    expect(
      reconcileExecutionRelocation(database, {
        parameters: reconcileParameters,
        recordedAt: "2026-08-22T01:03:01.000Z",
        requestDigest:
          executionRelocationReconcileRequestDigest(reconcileParameters),
      }).operation,
    ).toMatchObject({ state: "outcome_unknown" });
    expect(readSessionPlacement(database, session.id)?.fencingEpoch).toBe("1");
  });
});
