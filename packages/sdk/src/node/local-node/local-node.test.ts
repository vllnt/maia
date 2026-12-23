import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";

import { MaiaClientError } from "../../index.js";
import {
  cleanup,
  createDiscoveryFixture,
  SOCKET_CLOSE_PROOF_MS,
  startHttpFixture,
  withDeadline,
} from "../testing/discovery-fixture.js";
import { createNodeApiTransport } from "../transport/index.js";

import { connectNodeApi } from "./local-node.js";

void test("discovers the Node API and omits ambient browser credentials", async () => {
  const fixture = await createDiscoveryFixture("respond");
  try {
    const connection = await connectNodeApi({
      runtimeRootOverride: fixture.root,
    });
    assert.equal(connection.status.method, "node.status");
    assert.equal(connection.descriptor.endpoint.origin, fixture.http.origin);
    assert.deepEqual(fixture.http.requests, [
      { authorization: `Bearer ${fixture.token}` },
    ]);
  } finally {
    await cleanup(fixture);
  }
});

void test("cancels Node API discovery and closes its HTTP request", async () => {
  const fixture = await createDiscoveryFixture("hold");
  const controller = new AbortController();
  const request = connectNodeApi({
    runtimeRootOverride: fixture.root,
    signal: controller.signal,
  });
  try {
    await withDeadline(fixture.http.requestsReady, SOCKET_CLOSE_PROOF_MS);
    controller.abort();
    await assert.rejects(request, (error: unknown) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "cancelled");
      assert.equal(error.message, "The Maia Node API discovery was cancelled.");
      return true;
    });
    assert.equal(
      await withDeadline(fixture.http.closed, SOCKET_CLOSE_PROOF_MS),
      true,
    );
  } finally {
    controller.abort();
    await Promise.allSettled([request]);
    await cleanup(fixture);
  }
});

void test(
  "discovers a Node over a reach origin with the profile's credential and the same identity check",
  { skip: process.platform !== "linux" },
  async () => {
    const fixture = await createDiscoveryFixture("respond");
    const reach = await startHttpFixture("respond", "127.0.0.2");
    try {
      const connection = await connectNodeApi({
        origin: reach.origin,
        runtimeRootOverride: fixture.root,
      });
      assert.equal(connection.status.method, "node.status");
      assert.equal(connection.descriptor.endpoint.origin, reach.origin);
      assert.deepEqual(reach.requests, [
        { authorization: `Bearer ${fixture.token}` },
      ]);
      assert.deepEqual(fixture.http.requests, []);
    } finally {
      await reach.close();
      await cleanup(fixture);
    }
  },
);

void test("refuses an origin outside the endpoint schema before any request", async () => {
  const fixture = await createDiscoveryFixture("respond");
  const reach = await startHttpFixture("respond");
  try {
    await Promise.all(
      [
        "http://8.8.8.8:8443",
        "http://0.0.0.0:8443",
        "http://169.254.1.1:8443",
        "http://10.0.0.5:1023",
        "http://node-a.example.com:8443",
        "https://10.0.0.5:8443",
        "",
      ].map((origin) =>
        assert.rejects(
          connectNodeApi({ origin, runtimeRootOverride: fixture.root }),
          (error: unknown) => {
            assert.ok(error instanceof MaiaClientError);
            assert.equal(error.code, "transport_failure");
            assert.equal(
              error.message,
              "The Maia Node API could not be discovered: The requested Maia Node origin is invalid.",
            );
            assert.equal(
              Reflect.get(error.cause as object, "reason"),
              "endpoint_invalid",
            );
            return true;
          },
        ),
      ),
    );
    assert.deepEqual(fixture.http.requests, []);
    assert.deepEqual(reach.requests, []);
  } finally {
    await reach.close();
    await cleanup(fixture);
  }
});

void test("preserves an unknown outcome after Node API dispatch", async () => {
  const fixture = await createDiscoveryFixture("drop");
  try {
    await assert.rejects(
      connectNodeApi({ runtimeRootOverride: fixture.root }),
      (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, "outcome_unknown");
        return true;
      },
    );
  } finally {
    await cleanup(fixture);
  }
});

const statusRequest = (
  messageId: string,
): ProtocolRequestEnvelope<unknown> => ({
  kind: "request",
  messageId,
  payload: { method: "node.status", parameters: {} },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

(["malformed", "oversized"] as const).forEach((behavior) => {
  void test(`reports a ${behavior} answer to a read as invalid, not an unknown outcome`, async () => {
    const fixture = await createDiscoveryFixture(behavior);
    try {
      const transport = createNodeApiTransport({
        credential: fixture.token,
        endpoint: {
          observationPath: NODE_API_OBSERVATION_PATH,
          operationPath: NODE_API_OPERATION_PATH,
          origin: fixture.http.origin,
          transport: "http-websocket",
        },
      });
      await assert.rejects(
        transport.request(statusRequest(`node_api_${behavior}_response`)),
        (error: unknown) => {
          assert.ok(error instanceof MaiaClientError);
          assert.equal(error.code, "invalid_response");
          return true;
        },
      );
    } finally {
      await cleanup(fixture);
    }
  });
});
