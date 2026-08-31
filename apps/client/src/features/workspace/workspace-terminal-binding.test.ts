import assert from "node:assert/strict";
import test from "node:test";

import type { TerminalCreateResult } from "../terminal/terminal-client-port.ts";

import {
  cancelTerminalBindingAttempt,
  isTerminalCreateFenced,
  projectTerminalCreateCompletion,
  projectTerminalCreateResult,
} from "./workspace-terminal-binding.ts";

void test("an explicit terminal creation unknown outcome permanently requires recovery", () => {
  const result = projectTerminalCreateResult({
    effectPhase: "target-start",
    method: "terminal.create",
    outcome: "outcome_unknown",
    targetAttempt: "may-have-been-attempted",
  } as unknown as TerminalCreateResult);
  assert.deepEqual(result, { state: "outcome_unknown" });
});

void test("an aborted create is fenced even when a native acknowledgement races teardown", () => {
  const completion = projectTerminalCreateCompletion({
    aborted: true,
    projection: {
      state: "created",
      terminal: { id: "terminal-1" } as never,
    },
  });
  assert.deepEqual(completion, { state: "recovery_required" });
});

void test("create cancellation records a remount-visible workspace fence before abort", () => {
  const controller = new AbortController();
  const fences: string[] = [];
  const recoveryRequired = cancelTerminalBindingAttempt(
    { controller, mode: "create", workspaceId: "workspace-1" },
    (workspaceId) => {
      fences.push(workspaceId);
      assert.equal(controller.signal.aborted, false);
    },
  );
  assert.equal(controller.signal.aborted, true);
  assert.equal(recoveryRequired, true);
  assert.equal(isTerminalCreateFenced(fences, "workspace-1"), true);
  assert.equal(isTerminalCreateFenced(fences, "workspace-2"), false);
});

void test("read-only latest-terminal cancellation never creates a mutation recovery fence", () => {
  const controller = new AbortController();
  const fences: string[] = [];
  const recoveryRequired = cancelTerminalBindingAttempt(
    { controller, mode: "latest", workspaceId: "workspace-1" },
    (workspaceId) => {
      fences.push(workspaceId);
    },
  );
  assert.equal(controller.signal.aborted, true);
  assert.equal(recoveryRequired, false);
  assert.deepEqual(fences, []);
});
