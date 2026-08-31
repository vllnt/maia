import assert from "node:assert/strict";
import test from "node:test";

import {
  desktopTerminalBridgePolicy,
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./desktop-terminal.js";

void test("the Desktop bridge rejects oversized requests before native IPC", async () => {
  let invocations = 0;
  const invokeNative: DesktopTerminalInvoke = () => {
    invocations += 1;
    return Promise.resolve({} as never);
  };
  const transport = makeDesktopTerminalTransport(invokeNative);
  await assert.rejects(
    transport.request({
      payload: "x".repeat(desktopTerminalBridgePolicy.maximumRequestBytes),
    } as never),
    /byte bound/u,
  );
  assert.equal(invocations, 0);
});

void test("pre-dispatch cancellation never invokes the native bridge", async () => {
  let invocations = 0;
  const invokeNative: DesktopTerminalInvoke = () => {
    invocations += 1;
    return Promise.resolve({} as never);
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    makeDesktopTerminalTransport(invokeNative).request({} as never, {
      signal: controller.signal,
    }),
    /before dispatch/u,
  );
  assert.equal(invocations, 0);
});

void test("post-dispatch cancellation targets the exact request and removes its listener", async () => {
  let resolveRequest: (() => void) | undefined;
  const calls: {
    readonly command: string;
    readonly parameters: Record<string, unknown>;
  }[] = [];
  const invokeNative: DesktopTerminalInvoke = <T>(
    command: "terminal_cancel" | "terminal_request",
    parameters: Record<string, unknown>,
  ): Promise<T> => {
    calls.push({ command, parameters });
    if (command === "terminal_cancel") return Promise.resolve(false as T);
    return new Promise<T>((resolve) => {
      resolveRequest = () => {
        resolve({ ok: true } as T);
      };
    });
  };
  const controller = new AbortController();
  const request = makeDesktopTerminalTransport(invokeNative).request(
    { payload: "bounded" } as never,
    { signal: controller.signal },
  );
  assert.equal(calls.length, 1);
  controller.abort();
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.command, "terminal_cancel");
  assert.equal(calls[1]?.parameters.requestId, calls[0]?.parameters.requestId);
  resolveRequest?.();
  await request;
  controller.signal.dispatchEvent(new Event("abort"));
  await Promise.resolve();
  assert.equal(calls.length, 2);
});
