import assert from "node:assert/strict";
import test from "node:test";

import { type LocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  makeTerminalClientService,
  scanLatestTerminal,
  timeoutReasonForTerminalOperation,
} from "./terminal.js";
import { unavailableTerminalClient } from "./terminal-unavailable.js";

void test("the terminal service exposes only the active public methods", () => {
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
  assert.equal("renewController" in unavailableTerminalClient, false);
  assert.equal("restart" in unavailableTerminalClient, false);
});

void test("Effect interruption reaches the SDK request AbortSignal", async () => {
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
  const controller = new AbortController();
  const result = Effect.runPromiseExit(
    makeTerminalClientService(client).list({
      afterCursor: "0",
      limit: 1,
      workspaceId: "workspace-1",
    }),
    { signal: controller.signal },
  );
  controller.abort();
  const exit = await result;
  assert.equal(exit._tag, "Failure");
  assert.equal(observedSignal?.aborted, true);
});

void test("post-dispatch cancellation keeps an unknown mutation outcome", async () => {
  const service = makeTerminalClientService({
    writeTerminalInput: () =>
      Promise.reject(
        new MaiaClientError("cancelled", "cancelled", {
          cause: { reason: "outcome_unknown" },
        }),
      ),
  } as unknown as LocalNodeClient);
  const error = await Effect.runPromise(
    Effect.flip(service.write({} as never)),
  );
  assert.equal(error.reason, "outcome_unknown");
  assert.equal(timeoutReasonForTerminalOperation("read"), "timed_out");
  assert.equal(
    timeoutReasonForTerminalOperation("input.write"),
    "outcome_unknown",
  );
});

void test("latest-terminal scan traverses ascending pages in one bounded Effect", async () => {
  const pages = [
    {
      items: [
        { id: "terminal-old", state: "exited" },
        { id: "terminal-unavailable", state: "unavailable" },
      ],
      method: "terminal.list",
      nextCursor: "2",
    },
    {
      items: [{ id: "terminal-new", state: "running" }],
      method: "terminal.list",
    },
  ] as const;
  let page = 0;
  const service = {
    list: () => Effect.succeed(pages[page++]),
  } as unknown as ReturnType<typeof makeTerminalClientService>;
  const terminal = await Effect.runPromise(
    scanLatestTerminal(service, { workspaceId: "workspace-1" }),
  );
  assert.equal(terminal?.id, "terminal-new");
  assert.equal(page, 2);
});

void test("latest-terminal scan fails at four pages and is interruptible once", async () => {
  let pages = 0;
  const bounded = {
    list: () => {
      pages += 1;
      return Effect.succeed({
        items: [],
        method: "terminal.list",
        nextCursor: String(pages),
      });
    },
  } as unknown as ReturnType<typeof makeTerminalClientService>;
  const error = await Effect.runPromise(
    Effect.flip(scanLatestTerminal(bounded, { workspaceId: "workspace-1" })),
  );
  assert.equal(error.reason, "bounds_exceeded");
  assert.equal(pages, 4);

  let interruptedCalls = 0;
  const interrupted = {
    list: () => {
      interruptedCalls += 1;
      return Effect.never;
    },
  } as unknown as ReturnType<typeof makeTerminalClientService>;
  const controller = new AbortController();
  const result = Effect.runPromiseExit(
    scanLatestTerminal(interrupted, { workspaceId: "workspace-1" }),
    { signal: controller.signal },
  );
  controller.abort();
  const exit = await result;
  assert.equal(exit._tag, "Failure");
  assert.equal(interruptedCalls, 1);
});
