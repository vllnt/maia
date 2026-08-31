import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  type LocalNodeClient,
  MaiaClientError,
  makeTerminalClientService,
  timeoutReasonForTerminalOperation,
} from "./terminal-client-port.ts";
import { unavailableTerminalClient } from "./terminal-unavailable-adapter.ts";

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

void test("the SDK adapter forwards Effect interruption as AbortSignal cancellation", async () => {
  let observedSignal: AbortSignal | undefined;
  const client = {
    listTerminals: (_parameters, options) => {
      observedSignal = options.signal;
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          "abort",
          () => {
            reject(new Error("cancelled"));
          },
          { once: true },
        );
      });
    },
  } as LocalNodeClient;
  const service = makeTerminalClientService(client);
  const controller = new AbortController();
  const promise = Effect.runPromiseExit(
    service.list({ afterCursor: "0", limit: 1, workspaceId: "workspace-1" }),
    { signal: controller.signal },
  );
  controller.abort();
  const result = await promise;
  assert.equal(observedSignal?.aborted, true);
  assert.equal(result._tag, "Failure");
});

void test("native cancellation preserves before-dispatch cancellation and post-dispatch unknown outcome", async () => {
  const beforeDispatch = makeTerminalClientService({
    listTerminals: () =>
      Promise.reject(
        new MaiaClientError("cancelled", "cancelled", {
          cause: { reason: "cancelled_before_dispatch" },
        }),
      ),
  } as unknown as LocalNodeClient);
  const afterDispatch = makeTerminalClientService({
    writeTerminalInput: () =>
      Promise.reject(
        new MaiaClientError("cancelled", "cancelled", {
          cause: { reason: "outcome_unknown" },
        }),
      ),
  } as unknown as LocalNodeClient);

  const cancelled = await Effect.runPromise(
    Effect.flip(
      beforeDispatch.list({
        afterCursor: "0",
        limit: 1,
        workspaceId: "workspace-1",
      }),
    ),
  );
  const unknown = await Effect.runPromise(
    Effect.flip(afterDispatch.write({} as never)),
  );
  assert.equal(cancelled.reason, "cancelled");
  assert.equal(unknown.reason, "outcome_unknown");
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
