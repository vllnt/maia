import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  scriptedCall,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

const LIST = {
  defaultEditorId: "configured",
  editors: [
    {
      available: true,
      id: "configured",
      label: "my-editor",
      source: "configured",
    },
    {
      available: true,
      id: "com.example.editor",
      label: "Example Editor",
      source: "detected",
    },
  ],
  method: "editor.list",
} as const;

/** The Node's answer to an open: its receipt targets the Session or Project the request named. */
const opened = (parameters: unknown) => {
  const commandId = String(field(parameters, "commandId"));
  const sessionId = field(parameters, "sessionId");
  const target =
    typeof sessionId === "string"
      ? { id: sessionId, kind: "session" }
      : { id: String(field(parameters, "projectId")), kind: "project" };
  return {
    commandId,
    delivery: "new",
    editor: { id: "configured", label: "my-editor" },
    method: "editor.open",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId,
      createdAt: "2026-12-07T12:00:00.000Z",
      eventCursor: "9",
      method: "editor.open",
      receiptId: "receipt_01",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: target.id, type: "editor" },
      updatedAt: "2026-12-07T12:00:00.000Z",
    },
    target,
  };
};

const run = async (argv: readonly string[]) => {
  const seen: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      ...NO_REMOTE_NODES,
      call: scriptedCall((payload) => {
        const exact = exactReference(payload);
        if (exact !== undefined) return exact;
        const method = String(field(payload, "method"));
        const parameters = field(payload, "parameters");
        seen.push([method, parameters]);
        return {
          ok: true,
          result: method === "editor.list" ? LIST : opened(parameters),
        };
      }),
    }),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("editor list asks the Node once and prints its answer as JSON", async () => {
  const shown = await run(["--json", "editor", "list"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.seen, [["editor.list", {}]]);
  assert.deepEqual(JSON.parse(shown.stdout), {
    ok: true,
    result: { command: "editor.list", result: LIST },
  });
});

void test("editor list prints one row per editor with the default marked", async () => {
  const shown = await run(["editor", "list"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /^ID\s+LABEL\s+SOURCE\s+AVAILABLE\n/u);
  assert.match(
    shown.stdout,
    /configured \(default\)\s+my-editor\s+configured\s+yes/u,
  );
  assert.match(
    shown.stdout,
    /com\.example\.editor\s+Example Editor\s+detected\s+yes/u,
  );
});

void test("editor open sends the file, its line, the editor and the Session, with a fresh command ID", async () => {
  const shown = await run([
    "--json",
    "editor",
    "open",
    "src/app.ts:12",
    "--session",
    "session_01",
    "--editor",
    "configured",
  ]);
  assert.equal(shown.code, 0, shown.stderr);
  const [[method, parameters] = []] = shown.seen;
  assert.equal(method, "editor.open");
  assert.match(String(field(parameters, "commandId")), /^command_/u);
  assert.deepEqual(
    { ...(parameters as object), commandId: "x" },
    {
      commandId: "x",
      editorId: "configured",
      line: 12,
      path: "src/app.ts",
      sessionId: "session_01",
    },
  );
  assert.equal(
    field(field(JSON.parse(shown.stdout), "result"), "command"),
    "editor.open",
  );
});

void test("editor open names the folder alone, by a Project, and reuses a given command ID", async () => {
  const shown = await run([
    "editor",
    "open",
    "--project",
    "project_01",
    "--command-id",
    "command_retry",
  ]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.seen, [
    ["editor.open", { commandId: "command_retry", projectId: "project_01" }],
  ]);
});

void test("editor open refuses no target, both targets and a second path before asking the Node", async () => {
  const refusals = await Promise.all(
    [
      ["editor", "open", "src/app.ts"],
      ["editor", "open", "--session", "s1", "--project", "p1"],
      ["editor", "open", "a.ts", "b.ts", "--session", "s1"],
    ].map(run),
  );
  refusals.forEach((refused) => {
    assert.notEqual(refused.code, 0);
    assert.deepEqual(refused.seen, []);
  });
});
