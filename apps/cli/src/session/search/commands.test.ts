import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const AT = "2026-12-04T10:00:00.000Z";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

const TITLE_HIT = {
  at: AT,
  field: "title",
  projectId: "project_1",
  sessionId: "session_1",
  snippet: { ranges: [{ end: 6, start: 0 }], text: "Deploy the node" },
  title: "Deploy the node",
} as const;

const MESSAGE_HIT = {
  at: AT,
  field: "message",
  projectId: "project_1",
  role: "assistant",
  sessionId: "session_2",
  snippet: {
    ranges: [{ end: 14, start: 4 }],
    text: "The rollout finished and the deploy passed.",
  },
  turnId: "turn_9",
} as const;

const RESULT = {
  items: [TITLE_HIT, MESSAGE_HIT],
  method: "session.search",
  nextCursor: "cursor_next-1",
} as const;

type Script = { readonly answer?: ScriptedAnswer };

const run = async (argv: readonly string[], script: Script = {}) => {
  const seen: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      ...NO_REMOTE_NODES,
      call: scriptedCall((payload) => {
        const exact = exactReference(payload);
        if (exact !== undefined) return exact;
        seen.push([
          String(field(payload, "method")),
          field(payload, "parameters"),
        ]);
        return script.answer ?? { ok: true, result: RESULT };
      }),
    }),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session search sends the words as one query and prints the page as JSON", async () => {
  const shown = await run(["--json", "session", "search", "deploy", "node"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.seen, [["session.search", { query: "deploy node" }]]);
  assert.deepEqual(JSON.parse(shown.stdout), {
    ok: true,
    result: { command: "session.search", result: RESULT },
  });
});

void test("session search passes the Project, limit and cursor it is given, and leaves the page size to the Node otherwise", async () => {
  const bare = await run(["session", "search", "rollout"]);
  assert.deepEqual(bare.seen, [["session.search", { query: "rollout" }]]);
  const paged = await run([
    "session",
    "search",
    "rollout",
    "--project",
    "project_1",
    "--limit",
    "5",
    "--after",
    "cursor_next-1",
  ]);
  assert.equal(paged.code, 0, paged.stderr);
  assert.deepEqual(paged.seen, [
    [
      "session.search",
      {
        afterCursor: "cursor_next-1",
        limit: 5,
        projectId: "project_1",
        query: "rollout",
      },
    ],
  ]);
});

void test("session search prints one hit per line, with where it matched, then how to read the next page", async () => {
  const shown = await run(["session", "search", "deploy"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.stdout.split("\n"), [
    "session_1\ttitle\tDeploy the node",
    "session_2\tassistant\tThe rollout finished and the deploy passed.",
    "More: maia session search deploy --after cursor_next-1",
    "",
  ]);
});

void test("session search says when nothing matches and prints no next page", async () => {
  const none = await run(["session", "search", "zzz"], {
    answer: { ok: true, result: { items: [], method: "session.search" } },
  });
  assert.equal(none.code, 0, none.stderr);
  assert.equal(none.stdout, "No Session matches.\n");
});

void test("session search refuses a missing query and a limit outside 1 to 50 before it reaches the Node", async () => {
  const refused = await Promise.all(
    [
      ["session", "search"],
      ["session", "search", "   "],
      ["session", "search", "node", "--limit", "0"],
      ["session", "search", "node", "--limit", "51"],
      ["session", "search", "node", "--limit", "ten"],
    ].map((argv) => run(argv)),
  );
  assert.deepEqual(
    refused.map(({ code, seen }) => [code, seen.length]),
    refused.map(() => [64, 0]),
  );
  assert.match(refused[0]?.stderr ?? "", /Name what to search for/u);
  assert.match(refused[3]?.stderr ?? "", /1 to 50/u);
});

void test("session search reports a refusal of the Node, a Session credential's included, with the Node's code", async () => {
  const refused = await run(["--json", "session", "search", "node"], {
    answer: {
      error: {
        code: "role_denied",
        message: "This role may not search Sessions.",
        retryable: false,
      },
      ok: false,
    },
  });
  assert.equal(refused.code, 77);
  assert.equal(refused.stdout, "");
  assert.equal(
    field(field(JSON.parse(refused.stderr), "error"), "code"),
    "role_denied",
  );
});
