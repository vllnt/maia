import assert from "node:assert/strict";
import test from "node:test";

import type { SessionWaitParameters, SessionWaitResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { makeCliNodeOperations } from "../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../testing/cli.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { makeSessionClient } from "./client.js";
import { reached, waiting } from "./testing/wait.js";

const { createSession } = makeSessionClient(makeCliNodeOperations());

void test("rejects invalid session creation before local-node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* createSession({
        workspaceId: "invalid workspace",
      });

      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
    }).pipe(Effect.provide(testEnvironment([["MAIA_CLI_TEST_MODE", "1"]]))),
  ));

const scriptedNode = (results: readonly SessionWaitResult[]) => {
  const requests: SessionWaitParameters[] = [];
  const remaining = [...results];
  const transport = scriptedTransport((payload) => {
    const request = payload as { readonly parameters: SessionWaitParameters };
    requests.push(request.parameters);
    return { ok: true, result: remaining.shift() ?? waiting };
  });
  const node = makeCliNodeOperations({
    connector: scriptedConnector(scriptedConnection(transport)),
    discoveryOptions: {},
  });
  return { node, requests };
};

const input = (timeoutMilliseconds: number, state = "idle") => ({
  sessionId: "session_a",
  states: [state],
  timeoutMilliseconds,
});

void test("session wait repeats bounded Node waits until the Session reaches the state", async () => {
  const { node, requests } = scriptedNode([waiting, waiting, reached]);
  const result = await runWithCliServices(
    makeSessionClient(node).waitSession(input(60_000)),
  );
  assert.deepEqual(result, { ok: true, value: reached });
  assert.deepEqual(
    requests.map((request) => request.waitMilliseconds),
    [4000, 4000, 4000],
  );
});

void test("session wait never asks past its budget", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await runWithCliServices(
    makeSessionClient(node).waitSession(input(50)),
  );
  assert.deepEqual(result, { ok: true, value: waiting });
  assert.ok(
    requests.every((request) => request.waitMilliseconds <= 50),
    "no request asks for more than the whole budget",
  );
});

void test("session wait refuses an unknown state before any request", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await runWithCliServices(
    makeSessionClient(node).waitSession(input(9000, "sleeping")),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(requests, []);
});
