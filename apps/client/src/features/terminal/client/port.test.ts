import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { timeoutReasonForTerminalOperation } from "./port.ts";
import { unavailableTerminalClient } from "./unavailable-adapter.ts";

void test("the terminal port exposes only active terminal methods", () => {
  assert.deepEqual(Object.keys(unavailableTerminalClient).sort(), [
    "acquireController",
    "close",
    "create",
    "list",
    "listEvents",
    "read",
    "releaseController",
    "requestController",
    "resize",
    "show",
    "showControllerRequest",
    "signal",
    "write",
  ]);
  assert.equal("attachObserver" in unavailableTerminalClient, false);
  assert.equal("delete" in unavailableTerminalClient, false);
  assert.equal("reconcile" in unavailableTerminalClient, false);
  assert.equal("renewController" in unavailableTerminalClient, false);
  assert.equal("restart" in unavailableTerminalClient, false);
});

void test("the unavailable adapter fails closed with a typed offline error", async () => {
  const result = await Effect.runPromiseExit(
    unavailableTerminalClient.show({ terminalId: "terminal-1" }),
  );
  assert.equal(result._tag, "Failure");
  assert.match(String(result), /TerminalClientError|offline/u);
});

void test("a client-side deadline is conservative for every mutating operation", () => {
  assert.equal(timeoutReasonForTerminalOperation("read"), "timed_out");
  assert.equal(timeoutReasonForTerminalOperation("events.list"), "timed_out");
  assert.equal(
    timeoutReasonForTerminalOperation("controller.acquire"),
    "outcome_unknown",
  );
  assert.equal(
    timeoutReasonForTerminalOperation("input.write"),
    "outcome_unknown",
  );
  assert.equal(timeoutReasonForTerminalOperation("close"), "outcome_unknown");
});
