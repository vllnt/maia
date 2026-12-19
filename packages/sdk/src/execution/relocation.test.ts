import assert from "node:assert/strict";
import test from "node:test";

import { LOCAL_HOST_PROFILE_ID, MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import {
  executionRelocationApplyResultSchema,
  executionRelocationPlanResultSchema,
  executionRelocationReconcileResultSchema,
  executionRelocationShowResultSchema,
} from "@maiaos/protocol/execution-candidate";

import { createLocalNodeClient, MaiaClientError } from "../index.js";
import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type { LocalNodeRequester } from "../request/index.js";

import { makeExecutionRelocationOperations } from "./effect.js";
import type { ExecutionRelocationClient } from "./relocation.js";

type RecordedRequest = {
  readonly messageId: string;
  readonly method: string;
  readonly outputSchema: unknown;
  readonly parameters: unknown;
};

const planParameters = {
  expectedFencingEpoch: "1",
  expectedPlacementRevision: "1",
  expectedSessionRevision: "1",
  sessionId: "session_relocation_01",
  targetProfileId: LOCAL_HOST_PROFILE_ID,
} as const;

const planResult = (eligible: boolean) => ({
  method: "execution.relocation.plan",
  plan: {
    blockers: [],
    digest: `sha256:${"a".repeat(64)}`,
    eligible,
    expectedFencingEpoch: "1",
    expectedPlacementRevision: "1",
    expectedSessionRevision: "1",
    id: "relocation_plan_01",
    sessionId: planParameters.sessionId,
    sourceInstanceId: "exec_source",
    targetProfileId: LOCAL_HOST_PROFILE_ID,
    workspaceId: "workspace_01",
  },
});

const clientReturning = (result: unknown, methods: string[]) =>
  createLocalNodeClient({
    request(envelope) {
      methods.push((envelope.payload as { readonly method: string }).method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${envelope.messageId}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

void test("routes each relocation operation to its exact method and result schema", async () => {
  const recorded: RecordedRequest[] = [];
  const unanswered = new Error("recorded without a response");
  const request: LocalNodeRequester = (payload, outputSchema, options) => {
    recorded.push({
      messageId: options.messageId,
      method: payload.method,
      outputSchema,
      parameters: payload.parameters,
    });
    return Promise.reject(unanswered);
  };
  const client = toPromiseClient<ExecutionRelocationClient>(
    makeExecutionRelocationOperations(fromPromiseRequester(request)),
  );
  const applyParameters = {
    commandId: "command_relocation_01",
    expectedFencingEpoch: "1",
    expectedPlacementRevision: "1",
    expectedSessionRevision: "1",
    planDigest: `sha256:${"a".repeat(64)}`,
    planId: "relocation_plan_01",
    sessionId: planParameters.sessionId,
  } as const;
  const reconcileParameters = {
    commandId: "command_relocation_02",
    expectedOperationRevision: "2",
    relocationId: "relocation_01",
  } as const;
  const showParameters = { relocationId: "relocation_01" } as const;

  const isUnanswered = (error: unknown) => error === unanswered;
  await assert.rejects(
    client.planExecutionRelocation(planParameters, { messageId: "plan" }),
    isUnanswered,
  );
  await assert.rejects(
    client.applyExecutionRelocation(applyParameters, { messageId: "apply" }),
    isUnanswered,
  );
  await assert.rejects(
    client.showExecutionRelocation(showParameters, { messageId: "show" }),
    isUnanswered,
  );
  await assert.rejects(
    client.reconcileExecutionRelocation(reconcileParameters, {
      messageId: "reconcile",
    }),
    isUnanswered,
  );

  assert.deepEqual(recorded, [
    {
      messageId: "plan",
      method: "execution.relocation.plan",
      outputSchema: executionRelocationPlanResultSchema,
      parameters: planParameters,
    },
    {
      messageId: "apply",
      method: "execution.relocation.apply",
      outputSchema: executionRelocationApplyResultSchema,
      parameters: applyParameters,
    },
    {
      messageId: "show",
      method: "execution.relocation.show",
      outputSchema: executionRelocationShowResultSchema,
      parameters: showParameters,
    },
    {
      messageId: "reconcile",
      method: "execution.relocation.reconcile",
      outputSchema: executionRelocationReconcileResultSchema,
      parameters: reconcileParameters,
    },
  ]);
});

void test("returns a validated eligible relocation plan through the neutral client", async () => {
  const methods: string[] = [];
  const client = clientReturning(planResult(true), methods);

  const result = await client.planExecutionRelocation(planParameters, {
    messageId: "request_relocation_plan",
  });

  assert.deepEqual(methods, ["execution.relocation.plan"]);
  assert.equal(result.plan.eligible, true);
  assert.equal(result.plan.sessionId, planParameters.sessionId);
});

void test("rejects a relocation plan response that violates the protocol contract", async () => {
  const methods: string[] = [];
  const client = clientReturning(planResult(false), methods);

  await assert.rejects(
    client.planExecutionRelocation(planParameters, {
      messageId: "request_relocation_plan_invalid",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  assert.deepEqual(methods, ["execution.relocation.plan"]);
});
