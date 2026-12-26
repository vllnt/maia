import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeTestCli } from "../../../testing/cli.js";
import {
  answeringTransport,
  NO_REMOTE_NODES,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../../../testing/scripted-node.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { receipt, session } from "../testing/sessions.js";

void test("binds a gateway connection with the executor and model it serves", async () => {
  const capture = createIo();
  const executor = {
    connectionId: "connection_gateway",
    kind: "claude-code",
    model: "anthropic/claude-sonnet-4.5",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        assert.deepEqual(input, {
          commandId: receipt.commandId,
          connectionId: executor.connectionId,
          executor: executor.kind,
          model: executor.model,
          workspaceId: session.workspaceId,
        });
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, executor },
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--connection",
        executor.connectionId,
        "--harness",
        executor.kind,
        "--model",
        executor.model,
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(capture.stdout.join("")).result.result.executor,
    executor,
  );
});

void test("treats --name as the title and refuses both", async () => {
  const titles: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        titles.push(input.title);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session,
          },
        });
      },
    }),
  );
  const create = ["session", "create", "--workspace", session.workspaceId];
  assert.equal(
    await cli(
      [...create, "--harness", "codex-cli", "--name", "Fix build", "--json"],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.deepEqual(titles, ["Fix build"]);
  const refused = createIo();
  assert.equal(
    await cli([...create, "--name", "a", "--title", "b"], "0.0.0", refused.io),
    64,
  );
  assert.deepEqual(titles, ["Fix build"]);
});

void test("session create --label sends the labels and refuses a malformed or repeated key", async () => {
  const sent: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      createSession: (input) => {
        sent.push(input.labels);
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "session.create",
            receipt,
            session: { ...session, labels: { lane: "e1", owner: "ci-bot" } },
          },
        });
      },
    }),
  );
  const create = ["session", "create", "--workspace", session.workspaceId];
  const labeled = createIo();
  assert.equal(
    await cli(
      [
        ...create,
        "--harness",
        "codex-cli",
        "--label",
        "owner=ci-bot",
        "--label",
        "lane=e1",
        "--json",
      ],
      "0.0.0",
      labeled.io,
    ),
    0,
  );
  assert.deepEqual(sent, [{ lane: "e1", owner: "ci-bot" }]);
  assert.deepEqual(JSON.parse(labeled.stdout.join("")).result.result.labels, {
    lane: "e1",
    owner: "ci-bot",
  });
  const oneKeyValue = "Option '--label' takes key=value.";
  const oneLabelEach =
    "Option '--label' takes one key=value; repeat the option for more.";
  const refusals = [
    [["--label", "owner"], oneKeyValue],
    [["--label", "=ci-bot"], oneKeyValue],
    [
      ["--label", "owner=a", "--label", "owner=b"],
      "Label 'owner' is given twice.",
    ],
    [["--label", "goal=fix,owner=ci-bot"], oneLabelEach],
    [["--label=goal=fix,owner=ci-bot"], oneLabelEach],
    [
      ["--label", "owner=ci-bot", "--from-file", "tasks.txt"],
      "Option '--label' labels one Session; it cannot be used with '--from-file'.",
    ],
  ] as const;
  const outcomes = await Promise.all(
    refusals.map(async ([extra]) => {
      const refused = createIo();
      const code = await cli(
        [...create, "--harness", "codex-cli", ...extra],
        "0.0.0",
        refused.io,
      );
      return [code, refused.stderr.join("").split("\n")[0]];
    }),
  );
  assert.deepEqual(
    outcomes,
    refusals.map(([, message]) => [64, `maia: ${message}`]),
  );
  assert.equal(sent.length, 1);
});

void test("session create --role reaches the Node; another role is refused before it", async () => {
  const requests: unknown[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          answeringTransport(
            {
              delivery: "new",
              method: "session.create",
              receipt,
              session,
            },
            requests,
          ),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const created = createIo();
  assert.equal(
    await cli(
      [
        "--json",
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--role",
        "orchestrator",
      ],
      "0.0.0",
      created.io,
    ),
    0,
  );
  assert.deepEqual(requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        expectedRevision: "0",
        role: "orchestrator",
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const refused = createIo();
  assert.equal(
    await cli(
      [
        "--json",
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--role",
        "admin",
      ],
      "0.0.0",
      refused.io,
    ),
    64,
  );
  assert.equal(requests.length, 1);
});
