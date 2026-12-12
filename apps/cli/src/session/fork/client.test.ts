import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const at = "2026-12-12T12:00:00.000Z";
const binding = {
  expectedRevision: "4",
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-12-12T12:00:30.000Z",
} as const;

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** A Node that echoes each preview and answers each confirmation with a receipt of another command, which the SDK cannot verify. */
const unverifiedNode = (requests: unknown[]) =>
  scriptedTransport((payload): ScriptedAnswer => {
    const method = String(field(payload, "method"));
    const parameters = field(payload, "parameters");
    if (method.endsWith(".preview"))
      return {
        ok: true,
        result: {
          ...binding,
          commandId: field(parameters, "commandId"),
          method,
          ...(field(parameters, "mode") === undefined
            ? {}
            : { mode: field(parameters, "mode") }),
          path: "context-handoff",
          sessionId: field(parameters, "sessionId"),
          ...(method === "session.fork.preview"
            ? { turnId: "turn_01" }
            : { target: field(parameters, "target") }),
        },
      };
    return {
      ok: true,
      result: {
        delivery: "new",
        method,
        path: "context-handoff",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "1",
          commandId: "command_other",
          createdAt: at,
          eventCursor: "9",
          method: "session.create",
          receiptId: "receipt_other",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: "session_new", type: "session" },
          updatedAt: at,
        },
        session: {
          createdAt: at,
          id: "session_new",
          projectId: "project_1",
          revision: "1",
          schemaVersion: 4,
          state: "idle",
          updatedAt: at,
          workspaceId: "workspace_1",
          workspaceRevision: "1",
        },
        sourceSessionId: field(parameters, "sessionId"),
      },
    };
  }, requests);

/** One run of the CLI's own dependencies, with nothing in place of its Session client. */
const run = async (
  argv: readonly string[],
  requests: unknown[],
  input = "",
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(unverifiedNode(requests))),
      NO_REMOTE_NODES,
    ),
  )(argv, "0.0.0", {
    stderr: (chunk) => stderr.push(chunk),
    stdin: () => Effect.succeed(input),
    stdout: (chunk) => stdout.push(chunk),
  });
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

/** Each command, the command ID it sends and the target a switch names. */
const CASES: readonly {
  readonly command: "fork" | "switch";
  readonly commandId: string;
  readonly target: readonly string[];
}[] = [
  { command: "fork", commandId: "fork_1", target: [] },
  {
    command: "switch",
    commandId: "switch_1",
    target: ["--connection", "connection_02"],
  },
];

CASES.forEach(({ command, commandId, target }) => {
  void test(`session ${command} previews and confirms through the CLI's Session client, and an unverified confirmation names its command ID to reconcile`, async () => {
    const requests: unknown[] = [];
    const previewed = await run(
      [
        "--json",
        "session",
        command,
        "session_src",
        ...target,
        "--command-id",
        commandId,
        "--dry-run",
      ],
      requests,
    );
    assert.equal(previewed.code, 0, previewed.stderr);
    const confirmed = await run(
      ["--json", "session", command, "--confirm-stdin"],
      requests,
      previewed.stdout,
    );
    assert.equal(confirmed.code, 76, confirmed.stderr);
    const refused: unknown = JSON.parse(confirmed.stderr);
    assert.equal(field(field(refused, "error"), "code"), "outcome_unknown");
    assert.deepEqual(field(refused, "recovery"), { commandId });
    assert.deepEqual(
      requests.map((payload) => field(payload, "method")),
      [`session.${command}.preview`, `session.${command}.confirm`],
    );
  });
});
