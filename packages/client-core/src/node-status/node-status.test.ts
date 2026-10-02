import assert from "node:assert/strict";
import test from "node:test";

import { localNodeStatusResultSchema, MaiaClientError } from "@maiaos/sdk";
import { Effect } from "effect";

import { answerWith, scriptedClient } from "../testing/scripted-client.js";

import {
  makeNodeStatusClientService,
  NodeStatusClientError,
  projectNodeStatus,
  unavailableNodeStatusClient,
} from "./node-status.js";

const unobserved = (budget: string) => ({
  availableTrees: 0,
  budget,
  state: "unavailable",
  unavailableTrees: 1,
  warningTrees: 0,
});
const statusResult = {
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
      cpuTimeMilliseconds: unobserved("declared_per_tree_limit"),
      fileDescriptorCount: unobserved("unavailable_not_declared"),
      ioReadBytes: unobserved("unavailable_not_declared"),
      ioWriteBytes: unobserved("unavailable_not_declared"),
      observedPeakRssBytes: unobserved("declared_per_tree_limit"),
      processCount: unobserved("declared_per_tree_limit"),
      rssBytes: unobserved("declared_per_tree_limit"),
      treeCount: 1,
    },
    pressure: "healthy",
    supervision: { trackedTrees: 1, watcherFibers: 1 },
  },
  profile: "default",
  startedAt: "2026-08-21T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v28",
    schemaVersion: 28,
  },
};
const status = localNodeStatusResultSchema.parse(statusResult);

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

void test("node status reads its projection through the SDK request", async () => {
  const requests: { readonly messageId: string; readonly method: string }[] =
    [];
  const snapshot = await Effect.runPromise(
    makeNodeStatusClientService(
      scriptedClient((request) => {
        requests.push(request);
        return answerWith(statusResult)(request);
      }),
    ).read(),
  );
  assert.deepEqual(snapshot, projectNodeStatus(status));
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "node.status");
  assert.match(
    requests[0]?.messageId ?? "",
    /^desktop_node_status_[0-9a-f]{32}$/u,
  );
});

void test("node status interruption reaches the SDK request signal", async () => {
  let observedSignal: AbortSignal | undefined;
  const client = scriptedClient((request) => {
    observedSignal = request.signal;
    return Effect.never;
  });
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
  const client = scriptedClient(() =>
    Effect.fail(
      new MaiaClientError("transport_failure", "must not escape", {
        cause: Object.assign(new Error("must not escape"), {
          reason: "request_denied",
        }),
      }),
    ),
  );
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
