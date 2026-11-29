import assert from "node:assert/strict";
import test from "node:test";

import {
  type ExecutionRelocationPlanResult,
  LOCAL_HOST_PROFILE_ID,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeTestCli, unexpected } from "../testing/cli.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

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

const OPERATION = {
  cleanup: "pending",
  commandId: "relocate_1",
  id: "relocation_01",
  phase: "prepared",
  revision: "2",
  schemaVersion: "maia.execution-relocation/v1alpha1",
  sessionId: "session_01",
  sourceInstanceId: "exec_source",
  state: "prepared",
  workspaceId: "workspace_01",
} as const;
const RECORDED_AT = "2026-09-14T12:00:00.000Z";
const ANSWERS: Readonly<Record<string, unknown>> = {
  "execution.relocation.reconcile": {
    delivery: "new",
    method: "execution.relocation.reconcile",
    operation: OPERATION,
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "3",
      commandId: "reconcile_1",
      createdAt: RECORDED_AT,
      eventCursor: "7",
      method: "execution.relocation.reconcile",
      receiptId: "receipt_reconcile_01",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: "session_01", type: "session" },
      updatedAt: RECORDED_AT,
    },
  },
  "execution.relocation.show": {
    method: "execution.relocation.show",
    operation: OPERATION,
  },
};

/** The production CLI over a scripted Node that answers each relocation method. */
const runScripted = (argv: readonly string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const stdout: string[] = [];
      const stderr: string[] = [];
      const io: CliIo = {
        stderr: (text) => stderr.push(text),
        stdout: (text) => stdout.push(text),
      };
      const cli = makeCli(
        scriptedDependencies(
          scriptedConnector(
            scriptedConnection(
              scriptedTransport((payload) => {
                const method =
                  typeof payload === "object" && payload !== null
                    ? Reflect.get(payload, "method")
                    : undefined;
                return typeof method === "string" && method in ANSWERS
                  ? { ok: true, result: ANSWERS[method] }
                  : {
                      error: {
                        code: "storage_failed",
                        message: "unscripted",
                        retryable: false,
                      },
                      ok: false,
                    };
              }, requests),
            ),
          ),
        ),
      );
      const code = yield* cli(argv, "1.0.0", io);
      return {
        code,
        requests,
        stderr: stderr.join(""),
        stdout: stdout.join(""),
      };
    }),
  );

void test("relocation show reads one relocation and names its envelope", async () => {
  const shown = await runScripted([
    "--json",
    "execution",
    "relocation",
    "show",
    "relocation_01",
  ]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.requests, [
    {
      method: "execution.relocation.show",
      parameters: { relocationId: "relocation_01" },
    },
  ]);
  assert.deepEqual(JSON.parse(shown.stdout), {
    ok: true,
    result: {
      command: "execution.relocation.show",
      result: ANSWERS["execution.relocation.show"],
    },
  });
});

void test("relocation reconcile sends its revision fence and command id", async () => {
  const reconciled = await runScripted([
    "--json",
    "execution",
    "relocation",
    "reconcile",
    "relocation_01",
    "--expected-operation-revision",
    "2",
    "--command-id",
    "reconcile_1",
  ]);
  assert.equal(reconciled.code, 0, reconciled.stderr);
  assert.deepEqual(reconciled.requests, [
    {
      method: "execution.relocation.reconcile",
      parameters: {
        commandId: "reconcile_1",
        expectedOperationRevision: "2",
        relocationId: "relocation_01",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(reconciled.stdout), {
    ok: true,
    result: {
      command: "execution.relocation.reconcile",
      result: ANSWERS["execution.relocation.reconcile"],
    },
  });
});

void test("relocation reconcile without --expected-operation-revision exits 64 and sends nothing", async () => {
  const refused = await runScripted([
    "--json",
    "execution",
    "relocation",
    "reconcile",
    "relocation_01",
  ]);
  assert.equal(refused.code, 64);
  assert.deepEqual(refused.requests, []);
  assert.equal(refused.stdout, "");
  assert.equal(JSON.parse(refused.stderr).error.code, "invalid_argument");
});
