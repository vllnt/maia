import assert from "node:assert/strict";
import test from "node:test";

import type { SessionCreationOutcome, SessionCreationPlan } from "@maiaos/sdk";

import { CliArgumentError } from "../../command-line/input/index.js";

import { batchError, reportItem, withCommandId } from "./index.js";

const plan = (...lines: number[]): SessionCreationPlan => ({
  items: lines.map((line, index) => ({
    commands: {
      create: `command_${String(index)}`,
      send: `command_${String(index)}.send`,
      start: `command_${String(index)}.start`,
    },
    index,
    line,
  })),
  refusals: [],
  session: {},
  workspaceId: "workspace_1",
});

const stopped = (
  error: NonNullable<SessionCreationOutcome["error"]>,
): SessionCreationOutcome => ({
  error,
  index: 0,
  receipts: {},
  sent: {},
  stage: "unknown",
});

const maiaError = (
  fields: Partial<NonNullable<SessionCreationOutcome["error"]>> = {},
): NonNullable<SessionCreationOutcome["error"]> => ({
  _tag: "MaiaError",
  kind: "refused",
  operationId: "session.create",
  retryable: false,
  ...fields,
});

void test("an item carries its task line, and the command to reconcile only when its outcome is unknown", () => {
  const unknown = reportItem(
    plan(3),
    stopped(
      maiaError({ commandId: "command_0.send", kind: "outcome_unknown" }),
    ),
  );
  assert.equal(unknown.line, 3);
  assert.deepEqual(unknown.recovery, { commandId: "command_0.send" });
  const refused = reportItem(plan(3), {
    ...stopped(maiaError({ commandId: "command_0" })),
    stage: "refused",
  });
  assert.equal("recovery" in refused, false);
  const sent = reportItem(plan(3), {
    index: 0,
    receipts: {},
    sent: {},
    sessionId: "session_1",
    stage: "sent",
    turnId: "turn_1",
  });
  assert.deepEqual(Object.keys(sent).sort(), [
    "line",
    "receipts",
    "sessionId",
    "stage",
    "turnId",
  ]);
});

void test("an outcome with no matching plan item reports line 0", () => {
  assert.equal(reportItem(plan(), stopped(maiaError())).line, 0);
});

void test("the first failed item names why: the Session's failure, then the Node's words, then its code", () => {
  const failed = (error: ReturnType<typeof maiaError>) =>
    reportItem(plan(5), stopped(error));
  assert.deepEqual(
    batchError([
      failed(
        maiaError({
          code: "session_failed",
          failure: {
            code: "worker_start_failed",
            message: "It would not start.",
          },
          message: "ignored",
        }),
      ),
    ]),
    {
      code: "worker_start_failed",
      message: "It would not start.",
      retryable: false,
    },
  );
  assert.deepEqual(
    batchError([failed(maiaError({ code: "saturated", message: "Busy." }))]),
    { code: "saturated", message: "Busy.", retryable: false },
  );
  assert.deepEqual(batchError([failed(maiaError({ kind: "offline" }))]), {
    code: "offline",
    message: "Line 5 stopped at session.create: offline.",
    retryable: false,
  });
});

void test("a batch with no failed item has no error", () => {
  assert.equal(
    batchError([
      reportItem(plan(1), {
        index: 0,
        receipts: {},
        sent: {},
        stage: "sent",
      }),
    ]),
    undefined,
  );
});

void test("a command ID names the one task's steps, and no ID leaves the plan as it is", () => {
  const one = plan(1);
  const request: { readonly commandId?: string } = {};
  assert.equal(withCommandId(one, request.commandId), one);
  assert.deepEqual(withCommandId(one, "retry")?.items[0]?.commands, {
    create: "retry",
    send: "retry.send",
    start: "retry.start",
  });
});

void test("a command ID is refused for several tasks and when it leaves no room for a step suffix", () => {
  assert.throws(
    () => withCommandId(plan(1, 2), "retry"),
    (error) =>
      error instanceof CliArgumentError &&
      error.message.includes("names one Session"),
  );
  assert.equal(withCommandId(plan(1), "a".repeat(122)).items.length, 1);
  assert.throws(
    () => withCommandId(plan(1), "a".repeat(123)),
    (error) =>
      error instanceof CliArgumentError &&
      error.message.includes("at most 122 characters"),
  );
});
