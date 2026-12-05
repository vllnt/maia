import assert from "node:assert/strict";
import test from "node:test";

import type { CliIo } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  answeringTransport,
  NO_REMOTE_NODES,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

/** Output the test does not read. */
const ignore = () => {
  // The requests are under test, not the words.
};
const createIo = (): { readonly io: CliIo } => ({
  io: { stderr: ignore, stdout: ignore },
});

const createdAt = "2026-12-05T08:00:00.000Z";
const session = {
  createdAt,
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt,
  eventCursor: "8",
  method: "session.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: session.id, type: "session" },
  updatedAt: createdAt,
} as const;

void test("session create --goal sends the first goal with each --dod line and its --check, and refuses a stray line", async () => {
  const requests: unknown[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          answeringTransport(
            { delivery: "new", method: "session.create", receipt, session },
            requests,
          ),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const create = [
    "--json",
    "session",
    "create",
    "--workspace",
    session.workspaceId,
    "--command-id",
    receipt.commandId,
  ];
  assert.equal(
    await cli(
      [
        ...create,
        "--goal",
        "Ship the parser.",
        "--dod",
        "Tests pass, all of them.",
        "--check",
        "pnpm test",
        "--dod",
        "Docs updated.",
      ],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.deepEqual(requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        expectedRevision: "0",
        goal: {
          dod: [
            { run: "pnpm test", text: "Tests pass, all of them." },
            { text: "Docs updated." },
          ],
          text: "Ship the parser.",
        },
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const refusals = await Promise.all(
    [
      ["--dod", "Tests pass."],
      ["--goal-file", "goal.md"],
      ["--goal", "a", "--check", "pnpm test"],
    ].map((extra) => cli([...create, ...extra], "0.0.0", createIo().io)),
  );
  assert.deepEqual(refusals, [64, 64, 64]);
  assert.equal(requests.length, 1);
});
