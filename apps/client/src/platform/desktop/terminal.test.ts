import assert from "node:assert/strict";
import test from "node:test";

import { makeTerminalClientService } from "@maiaos/client-core/terminal";
import { MaiaClientError } from "@maiaos/sdk";
import { Deferred, Effect } from "effect";

import {
  createDesktopTerminalClient,
  desktopTerminalBridgePolicy,
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./terminal.ts";

const effectPromise = <T>(value: T): Promise<T> =>
  Effect.runPromise(Effect.succeed(value));

const nativeFailure = <T>(reason: string): Promise<T> =>
  Effect.runPromise(Effect.fail({ reason }));

const isClientError =
  (code: MaiaClientError["code"]) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

void test("the Desktop bridge rejects oversized requests before native IPC", async () => {
  let invocations = 0;
  const invokeNative: DesktopTerminalInvoke = () => {
    invocations += 1;
    return effectPromise({} as never);
  };
  const transport = makeDesktopTerminalTransport(invokeNative);
  await assert.rejects(
    transport.request({
      payload: "x".repeat(desktopTerminalBridgePolicy.maximumRequestBytes),
    } as never),
    isClientError("invalid_request"),
  );
  assert.equal(invocations, 0);
});

void test("pre-dispatch cancellation never invokes the native bridge", async () => {
  let invocations = 0;
  const invokeNative: DesktopTerminalInvoke = () => {
    invocations += 1;
    return effectPromise({} as never);
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    makeDesktopTerminalTransport(invokeNative).request({} as never, {
      signal: controller.signal,
    }),
    isClientError("cancelled"),
  );
  assert.equal(invocations, 0);
});

void test("maps retry-safe native failures without collapsing their categories", async () => {
  await Effect.runPromise(
    Effect.forEach(
      [
        ["request_denied", "invalid_request"],
        ["credential_invalid", "invalid_request"],
        ["cancelled_before_dispatch", "cancelled"],
        ["confirmation_declined", "cancelled"],
        ["confirmation_unavailable", "saturated"],
        ["deadline_before_dispatch", "deadline_exceeded"],
        ["saturated", "saturated"],
        ["outcome_unknown", "outcome_unknown"],
      ] as const,
      ([reason, code]) => {
        const invokeNative: DesktopTerminalInvoke = (command) =>
          command === "node_cancel"
            ? effectPromise(false as never)
            : nativeFailure(reason);
        return Effect.promise(() =>
          assert.rejects(
            makeDesktopTerminalTransport(invokeNative).request({} as never),
            isClientError(code),
          ),
        );
      },
    ),
  );
});

void test("an aborted dispatched request maps a malformed protocol error to unknown outcome", async () => {
  const deferred = await Effect.runPromise(Deferred.make<unknown>());
  const calls: {
    readonly command: string;
    readonly parameters: Record<string, unknown>;
  }[] = [];
  const invokeNative: DesktopTerminalInvoke = <T>(
    command: "node_cancel" | "node_request",
    parameters: Record<string, unknown>,
  ): Promise<T> => {
    calls.push({ command, parameters });
    return (
      command === "node_cancel"
        ? effectPromise(false)
        : Effect.runPromise(Deferred.await(deferred))
    ) as Promise<T>;
  };
  const controller = new AbortController();
  const request = createDesktopTerminalClient(invokeNative).showTerminal(
    { terminalId: "terminal_01" },
    { messageId: "request_desktop_unknown", signal: controller.signal },
  );
  await Effect.runPromise(Effect.yieldNow);
  assert.equal(calls[0]?.command, "node_request");
  controller.abort();
  await Effect.runPromise(Effect.yieldNow);
  assert.equal(calls[1]?.command, "node_cancel");
  assert.equal(calls[1]?.parameters.requestId, calls[0]?.parameters.requestId);
  await Effect.runPromise(
    Deferred.succeed(deferred, {
      correlationId: "request_desktop_unknown",
      kind: "response",
      messageId: "response_desktop_unknown",
      payload: {
        error: {
          code: "resource_not_found",
          message: "Malformed native response.",
          retryable: "not-a-boolean",
        },
        ok: false,
      },
      protocolVersion: "maia.protocol/v1alpha1",
    }),
  );
  await assert.rejects(request, isClientError("outcome_unknown"));
  controller.signal.dispatchEvent(new Event("abort"));
  await Effect.runPromise(Effect.yieldNow);
  assert.equal(calls.length, 2);
});

void test("an abort installed between admission checks cannot dispatch without cancellation", async () => {
  const commands: string[] = [];
  const invokeNative: DesktopTerminalInvoke = (command) => {
    commands.push(command);
    return effectPromise(false as never);
  };
  const controller = new AbortController();
  const signal = controller.signal;
  const addEventListener = signal.addEventListener.bind(signal);
  Object.defineProperty(signal, "addEventListener", {
    configurable: true,
    value: (...parameters: Parameters<AbortSignal["addEventListener"]>) => {
      addEventListener(...parameters);
      controller.abort();
    },
  });

  await assert.rejects(
    makeDesktopTerminalTransport(invokeNative).request({} as never, { signal }),
    isClientError("cancelled"),
  );
  await Effect.runPromise(Effect.yieldNow);
  assert.deepEqual(commands, ["node_cancel"]);
});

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

void test("the SDK adapter forwards Effect interruption as AbortSignal cancellation", async () => {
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

void test("a request names its Node only as local or a registered remote name", async () => {
  const targets: unknown[] = [];
  const invokeNative: DesktopTerminalInvoke = <T>(
    command: "node_cancel" | "node_request",
    parameters: Record<string, unknown>,
  ): Promise<T> => {
    if (command === "node_request") targets.push(parameters.target);
    return Effect.runPromise(
      Effect.fail({
        detail: "ssh: connect to host vps.example port 22: Connection refused",
        reason: "node_unreachable",
      }),
    );
  };
  const remote = makeDesktopTerminalTransport(invokeNative, "remote:vps");
  const local = makeDesktopTerminalTransport(invokeNative);
  const envelope = {
    kind: "request",
    messageId: "request_remote_target",
    payload: { method: "session.list", parameters: {} },
    protocolVersion: "maia.protocol/v1alpha1",
  } as const;
  const failure: unknown = await remote
    .request(envelope)
    .catch((error: unknown) => error);
  assert.ok(failure instanceof MaiaClientError);
  assert.equal(failure.code, "transport_failure");
  assert.deepEqual(failure.cause, {
    detail: "ssh: connect to host vps.example port 22: Connection refused",
    reason: "node_unreachable",
  });
  await assert.rejects(
    local.request(envelope),
    isClientError("transport_failure"),
  );
  assert.deepEqual(targets, ["remote:vps", undefined]);
});
