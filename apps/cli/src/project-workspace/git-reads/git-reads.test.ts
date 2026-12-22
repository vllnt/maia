import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedCall,
} from "../../testing/scripted-node.js";

const branches = {
  items: [
    {
      committedAt: "2026-11-26T09:00:00.000Z",
      current: true,
      headRevision: "a".repeat(40),
      kind: "local",
      name: "main",
      upstream: "origin/main",
    },
    {
      current: false,
      headRevision: "b".repeat(40),
      kind: "remote",
      name: "origin/main",
    },
  ],
  method: "workspace.branches.list",
  nextCursor: "refs/remotes/origin/main",
};
const codeHost = {
  host: "github.com",
  kind: "github",
  method: "workspace.code-host.show",
  remote: "origin",
  repository: "acme/app",
  workspaceId: "workspace_1",
};

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const call = scriptedCall((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answer;
  });
  const code = await makeTestCli({ call } as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("workspace branches list sends the filters and the cursor and prints one page", async () => {
  const json = await run(
    [
      "--json",
      "workspace",
      "branches",
      "list",
      "--workspace",
      "workspace_1",
      "--kind",
      "all",
      "--query",
      "main",
      "--limit",
      "2",
      "--after",
      "refs/heads/feature",
    ],
    { ok: true, result: branches },
  );
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "workspace.branches.list",
      parameters: {
        afterCursor: "refs/heads/feature",
        kind: "all",
        limit: 2,
        query: "main",
        workspaceId: "workspace_1",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "workspace.branches.list",
    result: branches,
  });
  const human = await run(
    ["workspace", "branches", "list", "--workspace", "workspace_1"],
    {
      ok: true,
      result: branches,
    },
  );
  assert.equal(
    human.stdout,
    [
      "   BRANCH       KIND    HEAD          UPSTREAM     COMMITTED",
      "*  main         local   aaaaaaaaaaaa  origin/main  2026-11-26T09:00:00.000Z",
      "   origin/main  remote  bbbbbbbbbbbb  -            -",
      "next: --after refs/remotes/origin/main",
      "",
    ].join("\n"),
  );
});

void test("workspace branches list refuses an unknown kind before the Node", async () => {
  const refused = await run(
    [
      "workspace",
      "branches",
      "list",
      "--workspace",
      "workspace_1",
      "--kind",
      "tags",
    ],
    { ok: true, result: branches },
  );
  assert.deepEqual([refused.code, refused.seen], [64, []]);
  assert.match(refused.stderr, /'--kind' must be local, remote or all/u);
});

void test("workspace code-host show prints the kind, host, repository and remote", async () => {
  const json = await run(
    ["--json", "workspace", "code-host", "show", "workspace_1"],
    { ok: true, result: codeHost },
  );
  assert.deepEqual(json.seen, [
    {
      method: "workspace.code-host.show",
      parameters: { workspaceId: "workspace_1" },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "workspace.code-host.show",
    result: codeHost,
  });
  const human = await run(["workspace", "code-host", "show", "workspace_1"], {
    ok: true,
    result: codeHost,
  });
  assert.equal(human.stdout, "github\tgithub.com\tacme/app\torigin\n");
  const unknown = await run(["workspace", "code-host", "show", "workspace_1"], {
    ok: true,
    result: {
      kind: "unknown",
      method: "workspace.code-host.show",
      workspaceId: "workspace_1",
    },
  });
  assert.equal(unknown.stdout, "unknown\t-\t-\t-\n");
});
