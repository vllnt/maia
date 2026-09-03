import assert from "node:assert/strict";
import test from "node:test";

import {
  type LocalNodeClient,
  type LocalNodeStatusResult,
  MaiaClientError,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  makeNodeStatusClientService,
  NodeStatusClientError,
  projectNodeStatus,
  unavailableNodeStatusClient,
} from "./node-status.js";

const status = {
  instanceId: "instance_client_status",
  lifecycle: "ready",
  method: "node.status",
  pid: 42,
  processResources: {
    activeTrees: 1,
    admission: {
      availableTrees: 7,
      capacity: 8,
      queuedSpawns: 0,
      state: "available",
      usedTrees: 1,
    },
    cleanupUnknownTrees: 0,
    nextStep: "none",
    pressure: "healthy",
  },
  profile: "default",
  startedAt: "2026-08-21T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v27",
    schemaVersion: 27,
  },
} as unknown as LocalNodeStatusResult;

void test("node status projects only bounded point-in-time client fields", () => {
  assert.deepEqual(projectNodeStatus(status), {
    instanceId: "instance_client_status",
    lifecycle: "ready",
    processResources: {
      activeTrees: 1,
      admission: status.processResources.admission,
      cleanupUnknownTrees: 0,
      nextStep: "none",
      pressure: "healthy",
    },
    profile: "default",
    startedAt: "2026-08-21T00:00:00.000Z",
    storage: status.storage,
  });
  assert.equal("pid" in projectNodeStatus(status), false);
  assert.equal(
    "observations" in projectNodeStatus(status).processResources,
    false,
  );
});

void test("node status interruption reaches the SDK request signal", async () => {
  let observedSignal: AbortSignal | undefined;
  const client = {
    status: (options) => {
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
    makeNodeStatusClientService(client).read(),
    { signal: controller.signal },
  );
  controller.abort();
  const exit = await result;
  assert.equal(exit._tag, "Failure");
  assert.equal(observedSignal?.aborted, true);
});

void test("node status maps native failures without exposing native detail", async () => {
  const client = {
    status: () =>
      Promise.reject(
        new MaiaClientError("transport_failure", "must not escape", {
          cause: Object.assign(new Error("must not escape"), {
            reason: "request_denied",
          }),
        }),
      ),
  } as unknown as LocalNodeClient;
  const error = await Effect.runPromise(
    Effect.flip(makeNodeStatusClientService(client).read()),
  );
  assert.ok(error instanceof NodeStatusClientError);
  assert.equal(error.reason, "denied");
  assert.doesNotMatch(error.message, /must not escape/u);
});

void test("the unavailable node status service fails closed", async () => {
  const error = await Effect.runPromise(
    Effect.flip(unavailableNodeStatusClient.read()),
  );
  assert.equal(error.reason, "offline");
});
