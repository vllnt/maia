import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  desktopNodeStatusBridgePolicy,
  type DesktopNodeStatusInvoke,
  makeDesktopNodeStatusPlatform,
  makeDesktopNodeStatusTransport,
} from "./desktop-node-status.ts";

const unavailableMetric = {
  availableTrees: 0,
  budget: "declared_per_tree_limit",
  state: "unavailable",
  unavailableTrees: 0,
  warningTrees: 0,
} as const;

const validStatus = {
  instanceId: "instance_desktop_status",
  lifecycle: "ready",
  method: "node.status",
  pid: 42,
  processResources: {
    activeTrees: 0,
    admission: {
      availableTrees: 8,
      capacity: 8,
      queuedSpawns: 0,
      state: "available",
      usedTrees: 0,
    },
    capability: {
      hardLimitEnforcement: "unavailable",
      metricSampling: "host_sampled",
      mode: "macos_cooperative",
      observedPressureTermination: "disabled",
      releaseQualified: false,
      sourceCandidate: true,
    },
    cleanupUnknownTrees: 0,
    fencedTrees: 0,
    nextStep: "none",
    observations: {
      cpuTimeMilliseconds: unavailableMetric,
      fileDescriptorCount: {
        ...unavailableMetric,
        budget: "unavailable_not_declared",
      },
      ioReadBytes: {
        ...unavailableMetric,
        budget: "unavailable_not_declared",
      },
      ioWriteBytes: {
        ...unavailableMetric,
        budget: "unavailable_not_declared",
      },
      observedPeakRssBytes: unavailableMetric,
      processCount: unavailableMetric,
      rssBytes: unavailableMetric,
      treeCount: 0,
    },
    pressure: "healthy",
    supervision: { trackedTrees: 0, watcherFibers: 0 },
  },
  profile: "default",
  startedAt: "2026-08-21T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v28",
    schemaVersion: 28,
  },
} as const;

void test("the Desktop node status adapter uses only its dedicated command", async () => {
  const calls: {
    readonly command: string;
    readonly parameters: Record<string, unknown>;
  }[] = [];
  const invokeNative: DesktopNodeStatusInvoke = <T>(
    command: "node_status" | "terminal_cancel",
    parameters: Record<string, unknown>,
  ) => {
    calls.push({ command, parameters });
    if (command === "terminal_cancel") return Promise.resolve(false as T);
    const envelope = parameters.envelope as { readonly messageId: string };
    return Promise.resolve({
      correlationId: envelope.messageId,
      kind: "response",
      messageId: "node_status_response",
      payload: { ok: true, result: validStatus },
      protocolVersion: "maia.protocol/v1alpha1",
    } as T);
  };
  const platform = makeDesktopNodeStatusPlatform(invokeNative);
  const status = await Effect.runPromise(platform.service.read());

  assert.equal(platform.availability, "desktop-local");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.command, "node_status");
  assert.equal(calls[0]?.parameters.deadlineMs, 5000);
  assert.match(String(calls[0]?.parameters.requestId), /^renderer_[a-z0-9]+$/u);
  assert.deepEqual(status, {
    instanceId: validStatus.instanceId,
    lifecycle: "ready",
    processResources: {
      activeTrees: 0,
      admission: validStatus.processResources.admission,
      cleanupUnknownTrees: 0,
      nextStep: "none",
      pressure: "healthy",
    },
    profile: "default",
    startedAt: validStatus.startedAt,
    storage: validStatus.storage,
  });
});

void test("the Desktop node status transport denies every other method", async () => {
  let invocations = 0;
  const transport = makeDesktopNodeStatusTransport(() => {
    invocations += 1;
    return Promise.resolve({} as never);
  });
  await assert.rejects(
    transport.request({
      kind: "request",
      messageId: "wrong_method",
      payload: { method: "node.shutdown", parameters: {} },
      protocolVersion: "maia.protocol/v1alpha1",
    }),
    /denied/u,
  );
  assert.equal(invocations, 0);
});

void test("post-dispatch cancellation targets the exact status request", async () => {
  let resolveRequest: (() => void) | undefined;
  const calls: {
    readonly command: string;
    readonly parameters: Record<string, unknown>;
  }[] = [];
  const invokeNative: DesktopNodeStatusInvoke = <T>(
    command: "node_status" | "terminal_cancel",
    parameters: Record<string, unknown>,
  ) => {
    calls.push({ command, parameters });
    if (command === "terminal_cancel") return Promise.resolve(false as T);
    return new Promise<T>((resolve) => {
      resolveRequest = () => {
        resolve({ ok: true } as T);
      };
    });
  };
  const controller = new AbortController();
  const request = makeDesktopNodeStatusTransport(invokeNative).request(
    {
      kind: "request",
      messageId: "cancel_status",
      payload: { method: "node.status", parameters: {} },
      protocolVersion: "maia.protocol/v1alpha1",
    },
    { signal: controller.signal },
  );
  controller.abort();
  await Promise.resolve();
  assert.equal(calls[1]?.command, "terminal_cancel");
  assert.equal(calls[1]?.parameters.requestId, calls[0]?.parameters.requestId);
  resolveRequest?.();
  await request;
  controller.signal.dispatchEvent(new Event("abort"));
  await Promise.resolve();
  assert.equal(calls.length, 2);
});

void test("pre-dispatch cancellation and native output bounds fail closed", async () => {
  let invocations = 0;
  const invokeNative: DesktopNodeStatusInvoke = <T>() => {
    invocations += 1;
    return Promise.resolve({
      padding: "x".repeat(
        desktopNodeStatusBridgePolicy.maximumResponseBytes + 1,
      ),
    } as T);
  };
  const transport = makeDesktopNodeStatusTransport(invokeNative);
  const envelope = {
    kind: "request",
    messageId: "bounded_status",
    payload: { method: "node.status", parameters: {} },
    protocolVersion: "maia.protocol/v1alpha1",
  } as const;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    transport.request(envelope, { signal: controller.signal }),
    /before dispatch/u,
  );
  assert.equal(invocations, 0);
  await assert.rejects(transport.request(envelope), /response exceeds/u);
  assert.equal(invocations, 1);
});
