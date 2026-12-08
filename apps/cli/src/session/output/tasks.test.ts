import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";

import { formatSessionList } from "./tasks.js";

const at = "2026-12-08T12:00:00.000Z";
const until = "2026-12-08T13:00:00.000Z";
const session = {
  createdAt: at,
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;

void test("the person's list shows which Sessions are unread and until when one is snoozed", () => {
  const text = formatSessionList({
    items: [
      { ...session, unread: true },
      { ...session, id: "session_02", snoozedUntil: until, unread: false },
    ],
    method: "session.list",
  });
  assert.match(text, /LAST ACTIVE +UNREAD +SNOOZED UNTIL\n/u);
  assert.match(text, /session_01 .* yes +- *\n/u);
  assert.match(text, new RegExp(`session_02 .* - +${until} *\\n`, "u"));
  const plain = formatSessionList({ items: [session], method: "session.list" });
  assert.doesNotMatch(plain, /UNREAD|SNOOZED/u);
});

void test("session list --snoozed asks for the person's snoozed Sessions alone", async () => {
  const sent: unknown[] = [];
  const output: string[] = [];
  const listSessions: CliDependencies["listSessions"] = (input) =>
    Effect.sync(() => {
      sent.push(input);
      return {
        ok: true as const,
        value: { items: [], method: "session.list" as const },
      };
    });
  const code = await makeTestCli({ listSessions } as CliDependencies)(
    ["session", "list", "--project", "project_01", "--snoozed"],
    "0.0.0",
    {
      stderr: (text) => output.push(text),
      stdout: (text) => output.push(text),
    },
  );
  assert.equal(code, 0, output.join(""));
  assert.deepEqual(sent, [
    {
      afterCursor: "0",
      limit: 20,
      projectId: "project_01",
      snoozed: true,
    },
  ]);
});

void test("session list leaves out a snoozed Session itself and sends no filter, so an older Node takes it", async () => {
  const sent: unknown[] = [];
  const output: string[] = [];
  const listSessions: CliDependencies["listSessions"] = (input) =>
    Effect.sync(() => {
      sent.push(input);
      return {
        ok: true as const,
        value: {
          items: [
            { ...session, unread: true },
            { ...session, id: "session_02", snoozedUntil: until },
          ],
          method: "session.list" as const,
        },
      };
    });
  const code = await makeTestCli({ listSessions } as CliDependencies)(
    ["session", "list", "--project", "project_01"],
    "0.0.0",
    {
      stderr: (text) => output.push(text),
      stdout: (text) => output.push(text),
    },
  );
  assert.equal(code, 0, output.join(""));
  assert.deepEqual(sent, [
    { afterCursor: "0", limit: 20, projectId: "project_01" },
  ]);
  assert.match(output.join(""), /session_01/u);
  assert.doesNotMatch(output.join(""), /session_02/u);
});
