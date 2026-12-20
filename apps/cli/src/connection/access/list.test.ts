import assert from "node:assert/strict";
import test from "node:test";

import { answering, grant, grantId, project } from "./testing/access-node.js";

void test("grant list sends its filters and prints one row per grant", async () => {
  const output = answering({
    ok: true,
    result: { items: [grant], method: "connection.grant.list" },
  });
  assert.equal(
    await output.run([
      "connection",
      "grant",
      "list",
      "--connection",
      "connection_01",
      "--project",
      "project_01",
      "--state",
      "active",
      "--limit",
      "5",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "connection.grant.list",
      parameters: {
        connectionId: "connection_01",
        limit: 5,
        scope: project,
        state: "active",
      },
    },
  ]);
  assert.equal(
    output.stdout.join(""),
    `${grantId}\tconnection_01\tproject:project_01\tactive\trevision=1\n`,
  );
});

void test("an empty grant list says so and a bad state never reaches the Node", async () => {
  const empty = answering({
    ok: true,
    result: { items: [], method: "connection.grant.list" },
  });
  assert.equal(await empty.run(["connection", "grant", "list"]), 0);
  assert.equal(empty.stdout.join(""), "No grants.\n");
  const refused = answering({ ok: true, result: {} });
  assert.equal(
    await refused.run(["connection", "grant", "list", "--state", "gone"]),
    64,
  );
  assert.deepEqual(refused.requests, []);
});
