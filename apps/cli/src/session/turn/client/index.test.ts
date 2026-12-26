import assert from "node:assert/strict";
import test from "node:test";

import { makeCliNodeOperations } from "../../../local-node/index.js";
import { runWithCliServices } from "../../../testing/cli.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedConnector,
} from "../../../testing/scripted-node.js";
import {
  cancelled,
  edited,
  promoted,
  queue,
  receipt,
  runningTurn,
} from "../testing/queue.js";

import { makeTurnClient } from "./index.js";

/** The real turn client over the SDK and a Node that answers every request with `result`. */
const clientAnswering = (result: unknown) => {
  const requests: unknown[] = [];
  const node = makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(answeringTransport(result, requests)),
    ),
    discoveryOptions: {},
  });
  return { client: makeTurnClient(node), requests };
};

void test("turn cancel and queue call their own Node operations", async () => {
  const cancel = clientAnswering(cancelled);
  const cancelResult = await runWithCliServices(
    cancel.client.cancelTurn({
      commandId: "cancel-2",
      expectedRevision: "1",
      turnId: "turn_2",
    }),
  );
  const list = clientAnswering(queue);
  const listResult = await runWithCliServices(
    list.client.listTurnQueue("session_1"),
  );
  assert.deepEqual(cancel.requests, [
    {
      method: "turn.cancel",
      parameters: {
        commandId: "cancel-2",
        expectedRevision: "1",
        turnId: "turn_2",
      },
    },
  ]);
  assert.deepEqual(cancelResult, { ok: true, value: cancelled });
  assert.deepEqual(list.requests, [
    { method: "turn.queue.list", parameters: { sessionId: "session_1" } },
  ]);
  assert.deepEqual(listResult, { ok: true, value: queue });
});

void test("turn queue promote and edit call their own Node operations", async () => {
  const promote = clientAnswering(promoted);
  const promoteResult = await runWithCliServices(
    promote.client.promoteQueuedTurn({
      commandId: "promote-2",
      expectedRevision: "1",
      turnId: "turn_2",
    }),
  );
  const edit = clientAnswering(edited);
  const editResult = await runWithCliServices(
    edit.client.editQueuedTurn({
      commandId: "edit-2",
      expectedRevision: "1",
      prompt: "Run the fast tests",
      turnId: "turn_2",
    }),
  );
  assert.deepEqual(promote.requests, [
    {
      method: "turn.queue.promote",
      parameters: {
        commandId: "promote-2",
        expectedRevision: "1",
        turnId: "turn_2",
      },
    },
  ]);
  assert.deepEqual(promoteResult, { ok: true, value: promoted });
  assert.deepEqual(edit.requests, [
    {
      method: "turn.queue.edit",
      parameters: {
        commandId: "edit-2",
        expectedRevision: "1",
        input: { text: "Run the fast tests", type: "text" },
        turnId: "turn_2",
      },
    },
  ]);
  assert.deepEqual(editResult, { ok: true, value: edited });
});

void test("turn send carries delivery now to the Node and no delivery when it queues", async () => {
  const sent = {
    delivery: "new",
    method: "turn.send",
    receipt: receipt("turn.send", "send-2"),
    turn: { ...runningTurn, id: "turn_2", state: "queued" },
  } as const;
  const input = {
    commandId: "send-2",
    expectedRevision: "5",
    prompt: "Run the tests",
    sessionId: "session_1",
  };
  const parameters = {
    commandId: "send-2",
    expectedRevision: "5",
    input: { text: "Run the tests", type: "text" },
    sessionId: "session_1",
  };
  const now = clientAnswering(sent);
  await runWithCliServices(now.client.sendTurn({ ...input, delivery: "now" }));
  const queued = clientAnswering(sent);
  await runWithCliServices(queued.client.sendTurn(input));
  assert.deepEqual(now.requests, [
    { method: "turn.send", parameters: { ...parameters, delivery: "now" } },
  ]);
  assert.deepEqual(queued.requests, [{ method: "turn.send", parameters }]);
});
