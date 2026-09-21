import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import { Deferred, Effect } from "effect";

import {
  createDesktopTerminalClient,
  desktopTerminalBridgePolicy,
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./desktop-terminal.ts";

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
        ["deadline_before_dispatch", "deadline_exceeded"],
        ["saturated", "saturated"],
        ["outcome_unknown", "outcome_unknown"],
      ] as const,
      ([reason, code]) => {
        const invokeNative: DesktopTerminalInvoke = (command) =>
          command === "terminal_cancel"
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
    command: "terminal_cancel" | "terminal_request",
    parameters: Record<string, unknown>,
  ): Promise<T> => {
    calls.push({ command, parameters });
    return (
      command === "terminal_cancel"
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
  assert.equal(calls[0]?.command, "terminal_request");
  controller.abort();
  await Effect.runPromise(Effect.yieldNow);
  assert.equal(calls[1]?.command, "terminal_cancel");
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
  assert.deepEqual(commands, ["terminal_cancel"]);
});
