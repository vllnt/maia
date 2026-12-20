import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeCliNodeOperations } from "../../local-node/index.js";
import { runWithCliServices } from "../../testing/cli.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedConnector,
} from "../../testing/scripted-node.js";

import { makeConnectionClient } from "./client.js";

/** The connection client over the real SDK client, on a Node that records each request. */
const recorded = () => {
  const requests: unknown[] = [];
  const client = makeConnectionClient(
    makeCliNodeOperations({
      connector: scriptedConnector(
        scriptedConnection(answeringTransport({}, requests)),
      ),
      discoveryOptions: {},
    }),
  );
  return { client, requests };
};

const methodsOf = (requests: readonly unknown[]) =>
  requests.map((payload) =>
    typeof payload === "object" && payload !== null && "method" in payload
      ? payload.method
      : undefined,
  );

void test("each connection and access operation reaches the Node as its own method", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { client, requests } = recorded();
      yield* client.listConnections({ limit: 10 });
      yield* client.showConnection({ connectionId: "connection_01" });
      yield* client.listConnectionGrants({ limit: 10 });
      yield* client.listConnectionPools({ limit: 10 });
      assert.deepEqual(methodsOf(requests), [
        "connection.list",
        "connection.show",
        "connection.grant.list",
        "connection.pool.list",
      ]);
    }),
  ));

void test("an input its schema refuses never reaches the Node", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { client, requests } = recorded();
      const refused = yield* client.listConnections({ limit: 0 });
      assert.equal(refused.ok, false);
      assert.deepEqual(requests, []);
    }),
  ));
