import assert from "node:assert/strict";
import test from "node:test";

import { makeTerminalClientService } from "@maiaos/client-core/terminal";
import { Deferred, Effect } from "effect";

import {
  createDesktopTerminalClient,
  type DesktopTerminalInvoke,
} from "./terminal.ts";

const nativeFailure = <T>(reason: string): Promise<T> =>
  Effect.runPromise(Effect.fail({ reason }));

const terminalWrite = {
  bytesBase64: Buffer.from("pwd\n").toString("base64"),
  commandId: "command_write_01",
  controller: {
    epoch: "1",
    expiresAt: "2026-08-11T22:00:00.000Z",
    id: "controller_01",
    revision: "1",
    terminalGeneration: 1,
    terminalId: "terminal_01",
  },
  expectedTerminalRevision: "1",
  inputId: "input_01",
  inputSequence: 1,
  terminalId: "terminal_01",
};

void test("the SDK adapter forwards Effect interruption as AbortSignal cancellation, under one renderer request ID", async () => {
  const settled = await Effect.runPromise(Deferred.make<never, unknown>());
  const calls: {
    readonly command: string;
    readonly parameters: Record<string, unknown>;
  }[] = [];
  const invokeNative: DesktopTerminalInvoke = (command, parameters) => {
    calls.push({ command, parameters });
    if (command === "node_cancel")
      Effect.runSync(
        Deferred.fail(settled, { reason: "cancelled_before_dispatch" }),
      );
    return Effect.runPromise(Deferred.await(settled));
  };
  const service = makeTerminalClientService(
    createDesktopTerminalClient(invokeNative),
  );
  const controller = new AbortController();
  const promise = Effect.runPromiseExit(
    service.list({ afterCursor: "0", limit: 1, workspaceId: "workspace-1" }),
    { signal: controller.signal },
  );
  controller.abort();
  const result = await promise;
  assert.equal(result._tag, "Failure");
  assert.deepEqual(
    calls.map(({ command }) => command),
    ["node_request", "node_cancel"],
  );
  assert.match(
    String(calls[0]?.parameters.requestId),
    /^renderer_[0-9a-f]{32}$/u,
  );
  assert.equal(calls[1]?.parameters.requestId, calls[0]?.parameters.requestId);
});

/** The terminal service over the real SDK and bridge; native IPC fails with `reason`. */
const nativeCancellation = (reason: string) =>
  makeTerminalClientService(
    createDesktopTerminalClient((command) =>
      command === "node_cancel"
        ? nativeFailure("ignored")
        : nativeFailure(reason),
    ),
  );

void test("native cancellation preserves before-dispatch cancellation and post-dispatch unknown outcome", async () => {
  const cancelled = await Effect.runPromise(
    Effect.flip(
      nativeCancellation("cancelled_before_dispatch").list({
        afterCursor: "0",
        limit: 1,
        workspaceId: "workspace-1",
      }),
    ),
  );
  const unknown = await Effect.runPromise(
    Effect.flip(nativeCancellation("outcome_unknown").write(terminalWrite)),
  );
  assert.equal(cancelled.reason, "cancelled");
  assert.equal(unknown.reason, "outcome_unknown");
});
