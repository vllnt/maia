import { describe, expect, it } from "vitest";

import { COMMAND_RECEIPT_SCHEMA_VERSION } from "../command-receipt/version.js";

import {
  attemptPlacementCreateParametersSchema,
  attemptPlacementSchema,
  EXECUTION_PLACEMENT_SCHEMA_VERSION,
  sessionPlacementCreateParametersSchema,
  sessionPlacementCreateResultSchema,
  sessionPlacementSchema,
} from "./placement-contract.js";

const common = {
  authority: { reason: "local_provider_unbound", status: "unavailable" },
  createdAt: "2026-08-21T00:00:00.000Z",
  fencingEpoch: "1",
  id: "placement_01",
  instanceId: "exec_01",
  instanceRevision: "1",
  lease: { reason: "worker_lease_unimplemented", status: "unavailable" },
  profileId: "execution_profile_local_host",
  profileRevision: "1",
  revision: "1",
  schemaVersion: EXECUTION_PLACEMENT_SCHEMA_VERSION,
  selection: {
    id: "placement_policy_local_default",
    kind: "policy",
    revision: "1",
    source: "node-default",
  },
  state: "current",
  updatedAt: "2026-08-21T00:00:00.000Z",
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;

describe("execution placement candidate contract", () => {
  it("keeps Session and Attempt placements structurally disjoint", () => {
    const session = {
      ...common,
      kind: "session",
      sessionId: "session_01",
      sessionRevision: "1",
    } as const;
    const attempt = {
      ...common,
      attemptId: "attempt_01",
      attemptRevision: "1",
      kind: "attempt",
      runId: "run_01",
      taskId: "task_01",
    } as const;
    expect(sessionPlacementSchema.parse(session)).toEqual(session);
    expect(attemptPlacementSchema.parse(attempt)).toEqual(attempt);
    expect(
      sessionPlacementSchema.safeParse({ ...session, attemptId: "attempt_01" })
        .success,
    ).toBe(false);
    expect(
      attemptPlacementSchema.safeParse({ ...attempt, sessionId: "session_01" })
        .success,
    ).toBe(false);
  });

  it("accepts only initial revision and fencing expectations", () => {
    const session = {
      commandId: "command_place_session",
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedSessionRevision: "1",
      expectedWorkspaceRevision: "2",
      instanceId: "exec_01",
      sessionId: "session_01",
    } as const;
    expect(sessionPlacementCreateParametersSchema.parse(session)).toEqual(
      session,
    );
    expect(
      sessionPlacementCreateParametersSchema.safeParse({
        ...session,
        expectedFencingEpoch: "1",
      }).success,
    ).toBe(false);
    expect(
      attemptPlacementCreateParametersSchema.safeParse({
        attemptId: "attempt_01",
        commandId: "command_place_attempt",
        expectedAttemptRevision: "1",
        expectedFencingEpoch: "0",
        expectedInstanceRevision: "1",
        expectedPlacementRevision: "0",
        expectedWorkspaceRevision: "2",
        instanceId: "exec_01",
        runId: "run_01",
        taskId: "task_01",
      }).success,
    ).toBe(true);
  });

  it("correlates profile selections and placement receipt authority", () => {
    const placement = {
      ...common,
      kind: "session",
      selection: {
        id: common.profileId,
        kind: "profile",
        revision: common.profileRevision,
        source: "workspace",
      },
      sessionId: "session_01",
      sessionRevision: "1",
    } as const;
    expect(sessionPlacementSchema.parse(placement)).toEqual(placement);
    expect(
      sessionPlacementSchema.safeParse({
        ...placement,
        selection: { ...placement.selection, revision: "2" },
      }).success,
    ).toBe(false);
    const result = {
      delivery: "new",
      method: "execution.placement.create",
      placement,
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: placement.revision,
        commandId: "command_place_session",
        createdAt: common.createdAt,
        eventCursor: "1",
        method: "execution.placement.create",
        receiptId: "receipt_place_session",
        schemaVersion: COMMAND_RECEIPT_SCHEMA_VERSION,
        state: "succeeded",
        target: { id: placement.id, type: "execution-placement" },
        updatedAt: common.updatedAt,
      },
    } as const;
    expect(sessionPlacementCreateResultSchema.parse(result)).toEqual(result);
    expect(
      sessionPlacementCreateResultSchema.safeParse({
        ...result,
        receipt: { ...result.receipt, actorId: "actor_other" },
      }).success,
    ).toBe(false);
  });

  it("rejects fabricated lease, authority, or relocation state", () => {
    const placement = {
      ...common,
      kind: "session",
      sessionId: "session_01",
      sessionRevision: "1",
    } as const;
    expect(
      sessionPlacementSchema.safeParse({
        ...placement,
        lease: { expiresAt: common.createdAt, status: "active" },
      }).success,
    ).toBe(false);
    expect(
      sessionPlacementSchema.safeParse({
        ...placement,
        state: "relocating",
      }).success,
    ).toBe(false);
  });
});
