import { describe, expect, it } from "vitest";

import { LOCAL_HOST_PROFILE_ID } from "./contract.js";
import {
  EXECUTION_RELOCATION_SCHEMA_VERSION,
  executionRelocationApplyResultSchema,
  executionRelocationPlanParametersSchema,
  executionRelocationPlanResultSchema,
} from "./relocation-operation-contract.js";

const recordedAt = "2026-08-22T01:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;

describe("execution relocation contract", () => {
  it("accepts an eligible local-host plan and a succeeded apply projection", () => {
    const plan = executionRelocationPlanResultSchema.parse({
      method: "execution.relocation.plan",
      plan: {
        blockers: [],
        digest,
        eligible: true,
        expectedFencingEpoch: "1",
        expectedPlacementRevision: "1",
        expectedSessionRevision: "1",
        id: "relocation_plan_01",
        sessionId: "session_01",
        sourceInstanceId: "exec_source",
        targetProfileId: LOCAL_HOST_PROFILE_ID,
        workspaceId: "workspace_01",
      },
    });
    expect(plan.plan.eligible).toBe(true);
    expect(
      executionRelocationPlanParametersSchema.parse({
        expectedFencingEpoch: "1",
        expectedPlacementRevision: "1",
        expectedSessionRevision: "1",
        sessionId: "session_01",
        targetProfileId: LOCAL_HOST_PROFILE_ID,
      }).targetProfileId,
    ).toBe(LOCAL_HOST_PROFILE_ID);
    expect(() =>
      executionRelocationPlanResultSchema.parse({
        method: "execution.relocation.plan",
        plan: { ...plan.plan, eligible: false },
      }),
    ).toThrow();
    const applied = executionRelocationApplyResultSchema.parse({
      checkpoint: {
        byteLength: 12,
        contentDigest: digest,
        createdAt: recordedAt,
        id: "checkpoint_relocation_01",
        kind: "local-identity",
        schemaVersion: EXECUTION_RELOCATION_SCHEMA_VERSION,
        sourceInstanceId: "exec_source",
        sourceRevision: "b".repeat(40),
        targetInstanceId: "exec_target",
        workspaceId: "workspace_01",
      },
      delivery: "new",
      method: "execution.relocation.apply",
      operation: {
        checkpointId: "checkpoint_relocation_01",
        cleanup: "clean",
        commandId: "command_relocation_01",
        fencingEpoch: "2",
        id: "relocation_01",
        phase: "completed",
        placementRevision: "2",
        revision: "2",
        schemaVersion: EXECUTION_RELOCATION_SCHEMA_VERSION,
        sessionId: "session_01",
        sourceInstanceId: "exec_source",
        state: "succeeded",
        targetInstanceId: "exec_target",
        workspaceId: "workspace_01",
      },
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "2",
        commandId: "command_relocation_01",
        createdAt: recordedAt,
        eventCursor: "1",
        method: "execution.relocation.apply",
        receiptId: "receipt_relocation_01",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "session_01", type: "session" },
        updatedAt: recordedAt,
      },
    });
    expect(applied.operation.state).toBe("succeeded");
  });
});
