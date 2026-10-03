import assert from "node:assert/strict";
import test from "node:test";

import {
  type ExecutionRelocationPlanResult,
  LOCAL_HOST_PROFILE_ID,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli, unexpected } from "../testing/cli.js";

import type {
  ApplyExecutionRelocationInput,
  PlanExecutionRelocationInput,
} from "./client.js";

const PLAN: ExecutionRelocationPlanResult = {
  method: "execution.relocation.plan",
  plan: {
    blockers: [],
    digest: `sha256:${"a".repeat(64)}`,
    eligible: true,
    expectedFencingEpoch: "1",
    expectedPlacementRevision: "2",
    expectedSessionRevision: "3",
    id: "relocation_plan_01",
    sessionId: "session_01",
    sourceInstanceId: "exec_source",
    targetProfileId: LOCAL_HOST_PROFILE_ID,
    workspaceId: "workspace_01",
  },
};

const FENCE = [
  "--expected-session-revision",
  "3",
  "--expected-placement-revision",
  "2",
  "--expected-epoch",
  "1",
];

const run = async (
  dependencies: Partial<CliDependencies>,
  argv: readonly string[],
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies as CliDependencies)(
    argv,
    "1.0.0",
    io,
  );
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("relocation plan sends the Session's fence and prints the plan", async () => {
  const sent: PlanExecutionRelocationInput[] = [];
  const { code, stdout } = await run(
    {
      planExecutionRelocation: (input) =>
        Effect.sync(() => {
          sent.push(input);
          return { ok: true as const, value: PLAN };
        }),
    },
    ["execution", "relocation", "plan", "session_01", ...FENCE],
  );
  assert.equal(code, 0);
  assert.deepEqual(sent, [
    {
      expectedFencingEpoch: "1",
      expectedPlacementRevision: "2",
      expectedSessionRevision: "3",
      sessionId: "session_01",
    },
  ]);
  assert.equal(stdout, "relocation_plan_01\ttrue\t0\n");
});

void test("relocation apply names its plan with --plan and refuses without it", async () => {
  const sent: ApplyExecutionRelocationInput[] = [];
  const apply = (input: ApplyExecutionRelocationInput) =>
    Effect.sync(() => {
      sent.push(input);
      return {
        error: { code: "storage_conflict", message: "moved", retryable: true },
        ok: false as const,
      };
    });
  const missing = await run({ applyExecutionRelocation: unexpected }, [
    "execution",
    "relocation",
    "apply",
    "session_01",
    "--plan-digest",
    PLAN.plan.digest,
    ...FENCE,
  ]);
  assert.equal(missing.code, 64);
  const applied = await run({ applyExecutionRelocation: apply }, [
    "--json",
    "execution",
    "relocation",
    "apply",
    "session_01",
    "--plan",
    "relocation_plan_01",
    "--plan-digest",
    PLAN.plan.digest,
    "--command-id",
    "relocate_1",
    ...FENCE,
  ]);
  assert.equal(applied.code, 75);
  assert.deepEqual(
    sent.map(({ commandId, planId, sessionId }) => [
      commandId,
      planId,
      sessionId,
    ]),
    [["relocate_1", "relocation_plan_01", "session_01"]],
  );
});
