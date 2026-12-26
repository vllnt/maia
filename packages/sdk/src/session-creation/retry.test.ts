import assert from "node:assert/strict";
import test from "node:test";

import {
  createSessions,
  MaiaClientError,
  planSessionCreation,
} from "../index.js";

import {
  ids,
  lost,
  makeNode,
  planOne,
  readingReceipts,
  settled,
  stages,
} from "./testing/fake-node.js";

void test("a fresh retry of the same plan, with no previous outcome, returns the first result after the Session moved on", async () => {
  const node = makeNode();
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "whole",
      text: "write the file",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const first = await createSessions(node.client, plan, { newId });
  assert.deepEqual(stages(first), ["sent"]);
  assert.deepEqual(
    node.calls.filter((call) => call.startsWith("receipt.get")),
    [],
    "a create the Node did not replay asks for no receipt",
  );

  const retried = await createSessions(node.client, plan, { newId });

  assert.strictEqual(retried[0]?.error, first[0]?.error);
  assert.deepEqual(stages(retried), ["sent"]);
  assert.equal(retried[0]?.sessionId, first[0]?.sessionId);
  assert.equal(retried[0]?.turnId, first[0]?.turnId);
  assert.deepEqual(retried[0]?.receipts.send, first[0]?.receipts.send);
  assert.equal(node.turns.length, 1);
});

/** A fresh retry after the first run's send failed `fault`: the task goes to the Node once. */
const retriesAfterLostSend = async (fault: "after" | "before") => {
  let armed = true;
  const node = makeNode((call) => {
    if (!armed || call.method !== "turn.send") return;
    armed = false;
    return fault;
  });
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "whole",
      text: "write the file",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const first = await createSessions(node.client, plan, { newId });
  assert.deepEqual(stages(first), ["unknown"], fault);

  const retried = await createSessions(node.client, plan, { newId });

  assert.deepEqual(stages(retried), ["sent"], fault);
  assert.equal(node.turns.length, 1, fault);
  assert.equal(
    node.calls.filter((call) => call.startsWith("turn.send")).length,
    fault === "before" ? 2 : 1,
    fault,
  );
  assert.equal(retried[0]?.turnId, "turn_1", fault);
};

void test("a fresh retry sends the task once when the first send never landed", () =>
  retriesAfterLostSend("before"));

void test("a fresh retry sends the task once when the first send's answer was lost", () =>
  retriesAfterLostSend("after"));

void test("a fresh retry under the same command IDs with other text settles nothing: the Node refuses its send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write alpha");
  await createSessions(node.client, plan, { newId });
  const other = {
    ...plan,
    items: plan.items.map((item) => ({ ...item, task: "write beta" })),
  };

  const retried = await createSessions(node.client, other, { newId });

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a send receipt of another Session settles nothing: the Node refuses the send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  // A second Session whose plan reuses the first one's send command.
  const items = plan.items.map(({ commands, index, line }) => ({
    commands: { ...commands, create: "command_b", start: "command_b_start" },
    index,
    line,
  }));
  await createSessions(node.client, { ...plan, items }, { newId });
  const withTask = items.map((item) => ({ ...item, task: "write the file" }));

  const retried = await createSessions(
    node.client,
    { ...plan, items: withTask },
    { newId },
  );

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_2", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a send receipt of another actor settles nothing: the Node refuses the send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const client = readingReceipts(node.client, async (parameters, options) => {
    const found = await node.client.getReceipt(parameters, options);
    return { ...found, receipt: { ...found.receipt, actorId: "actor_other" } };
  });

  const retried = await createSessions(client, plan, { newId });

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a credential that may not read receipts retries as before: it sends a task that never landed, once", async () => {
  let armed = true;
  const node = makeNode((call) => {
    if (!armed || call.method !== "turn.send") return;
    armed = false;
    return "before";
  });
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const denied = readingReceipts(node.client, () =>
    Promise.reject(
      new MaiaClientError("remote_error", "Denied.", {
        remoteError: {
          code: "role_denied",
          message: "The orchestrator role may not call receipt.get.",
          retryable: false,
        },
      }),
    ),
  );

  const retried = await createSessions(denied, plan, { newId });
  const again = await createSessions(denied, plan, { newId });

  assert.deepEqual(settled(retried), [
    ["sent", undefined, "session_1", "turn_1"],
  ]);
  // The Node refuses a landed send, as it did before the flow read receipts: never sent twice.
  assert.deepEqual(settled(again), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("an outcome settled from the Node's receipt, passed back as previous, settles only its own task", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write alpha");
  await createSessions(node.client, plan, { newId });
  const recovered = await createSessions(node.client, plan, { newId });
  assert.deepEqual(settled(recovered), [
    ["sent", undefined, "session_1", "turn_1"],
  ]);
  const calls = node.calls.length;
  const otherText = plan.items.map((item) => ({ ...item, task: "write beta" }));
  const otherSend = plan.items.map((item) => ({
    ...item,
    commands: { ...item.commands, send: "command_unused" },
  }));

  const changedText = await createSessions(
    node.client,
    { ...plan, items: otherText },
    { newId, previous: recovered },
  );
  const changedSend = await createSessions(
    node.client,
    { ...plan, items: otherSend },
    { newId, previous: recovered },
  );
  const unchanged = await createSessions(node.client, plan, {
    newId,
    previous: recovered,
  });

  const mismatch = [["refused", "previous_mismatch", undefined, undefined]];
  assert.deepEqual(settled(changedText), mismatch, "other text");
  assert.deepEqual(settled(changedSend), mismatch, "another send command");
  assert.deepEqual(unchanged, recovered, "the same plan stays settled");
  assert.equal(node.calls.length, calls, "no run reaches the Node");
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a send receipt whose turn carried files settles nothing: the Node refuses the send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const client = readingReceipts(node.client, async (parameters, options) => {
    const found = await node.client.getReceipt(parameters, options);
    const attachment = {
      byteLength: 4,
      mediaType: "image/png",
      name: "plan.png",
      sha256: "0".repeat(64),
    };
    return {
      ...found,
      result: { ...(found.result as object), attachments: [attachment] },
    };
  });

  const retried = await createSessions(client, plan, { newId });

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a receipt lookup whose answer was lost leaves the item unknown, naming the send's command", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const client = readingReceipts(node.client, () => Promise.reject(lost()));

  const [retried] = await createSessions(client, plan, { newId });

  assert.equal(retried?.stage, "unknown");
  assert.equal(retried?.error?.operationId, "turn.send");
  assert.equal(retried?.error?.commandId, plan.items[0]?.commands.send);
});
