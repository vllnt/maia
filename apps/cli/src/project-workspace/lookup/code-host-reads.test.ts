import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedProjectLookup,
} from "../../testing/scripted-node.js";

const connected = {
  host: "github.com",
  permission: "write",
  repository: "acme/app",
  state: "connected",
  viewer: "octo",
};
const signedOut = {
  command: "gh auth login",
  host: "github.com",
  reason: "The gh CLI on this Node has no sign-in to github.com.",
  repository: "acme/app",
  state: "gh_signed_out",
};
const fresh = {
  observedAt: "2026-12-04T10:00:00.000Z",
  refreshing: false,
  workspaceId: "workspace_1",
};
const pulls = {
  ...fresh,
  access: connected,
  items: [
    {
      author: "octo",
      checks: "failing",
      draft: true,
      number: 12,
      review: "approved",
      sessionId: "session_1",
      state: "open",
      title: "Add the panel",
      updatedAt: "2026-12-04T09:00:00Z",
      url: "https://github.com/acme/app/pull/12",
    },
  ],
  method: "workspace.code-host.pull-requests.list",
  nextCursor: "Y3Vyc29yOjE=",
};
const issues = {
  ...fresh,
  access: connected,
  items: [
    {
      assignees: [],
      comments: 2,
      labels: ["bug"],
      number: 7,
      state: "closed",
      title: "It breaks",
      updatedAt: "2026-12-04T09:00:00Z",
      url: "https://github.com/acme/app/issues/7",
    },
  ],
  method: "workspace.code-host.issues.list",
};

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const dependencies = scriptedProjectLookup((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answer;
  });
  const code = await makeTestCli(dependencies as CliDependencies)(
    argv,
    "0.0.0",
    {
      stderr: (text) => stderr.push(text),
      stdout: (text) => stdout.push(text),
    },
  );
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("workspace code-host access show prints the permission, or the state and its fix", async () => {
  const json = await run(
    [
      "--json",
      "workspace",
      "code-host",
      "access",
      "show",
      "workspace_1",
      "--refresh",
    ],
    {
      ok: true,
      result: {
        ...fresh,
        access: connected,
        method: "workspace.code-host.access.show",
      },
    },
  );
  assert.deepEqual(json.seen, [
    {
      method: "workspace.code-host.access.show",
      parameters: { refresh: true, workspaceId: "workspace_1" },
    },
  ]);
  assert.equal(
    JSON.parse(json.stdout).result.command,
    "workspace.code-host.access.show",
  );
  const human = await run(
    ["workspace", "code-host", "access", "show", "workspace_1"],
    {
      ok: true,
      result: {
        ...fresh,
        access: connected,
        method: "workspace.code-host.access.show",
        refreshError: "rate_limited",
      },
    },
  );
  assert.equal(
    human.stdout,
    "connected\tacme/app\twrite\tas octo\tread 2026-12-04T10:00:00.000Z, last refresh rate_limited\n",
  );
  const refused = await run(
    ["workspace", "code-host", "access", "show", "workspace_1"],
    {
      ok: true,
      result: {
        ...fresh,
        access: signedOut,
        method: "workspace.code-host.access.show",
      },
    },
  );
  assert.equal(
    refused.stdout,
    "gh_signed_out\tThe gh CLI on this Node has no sign-in to github.com.\nRun: gh auth login\n",
  );
});

void test("workspace code-host pull-requests list sends the filters and prints one page", async () => {
  const json = await run(
    [
      "--json",
      "workspace",
      "code-host",
      "pull-requests",
      "list",
      "--workspace",
      "workspace_1",
      "--state",
      "closed",
      "--mine",
      "--draft",
      "false",
      "--limit",
      "50",
      "--after",
      "Y3Vyc29yOjE=",
    ],
    { ok: true, result: pulls },
  );
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "workspace.code-host.pull-requests.list",
      parameters: {
        afterCursor: "Y3Vyc29yOjE=",
        draft: false,
        limit: 50,
        mine: true,
        state: "closed",
        workspaceId: "workspace_1",
      },
    },
  ]);
  const human = await run(
    [
      "workspace",
      "code-host",
      "pull-requests",
      "list",
      "--workspace",
      "workspace_1",
    ],
    { ok: true, result: pulls },
  );
  assert.deepEqual(human.seen, [
    {
      method: "workspace.code-host.pull-requests.list",
      parameters: { limit: 20, state: "open", workspaceId: "workspace_1" },
    },
  ]);
  assert.match(human.stdout, /^#\s+STATE\s+CHECKS\s+REVIEW/u);
  assert.match(
    human.stdout,
    /12\s+open draft\s+failing\s+approved\s+-\s+octo\s+2026-12-04T09:00:00Z\s+session_1\s+Add the panel/u,
  );
  assert.match(human.stdout, /next: --after Y3Vyc29yOjE=/u);
});

void test("workspace code-host lists print why when the repository is not readable", async () => {
  const refused = await run(
    ["workspace", "code-host", "issues", "list", "--workspace", "workspace_1"],
    { ok: true, result: { ...issues, access: signedOut, items: [] } },
  );
  assert.equal(
    refused.stdout,
    "gh_signed_out\tThe gh CLI on this Node has no sign-in to github.com.\nRun: gh auth login\n",
  );
  const listed = await run(
    [
      "workspace",
      "code-host",
      "issues",
      "list",
      "--workspace",
      "workspace_1",
      "--state",
      "closed",
    ],
    { ok: true, result: issues },
  );
  assert.match(
    listed.stdout,
    /7\s+closed\s+2\s+-\s+-\s+bug\s+2026-12-04T09:00:00Z\s+It breaks/u,
  );
});

void test("workspace code-host lists refuse a bad option before the Node", async () => {
  const cases = [
    ["pull-requests", "--state", "all"],
    ["pull-requests", "--draft", "maybe"],
    ["pull-requests", "--limit", "51"],
    ["issues", "--draft", "true"],
  ] as const;
  const refused = await Promise.all(
    cases.map(([kind, option, value]) =>
      run(
        [
          "workspace",
          "code-host",
          kind,
          "list",
          "--workspace",
          "workspace_1",
          option,
          value,
        ],
        { ok: true, result: pulls },
      ),
    ),
  );
  assert.deepEqual(
    refused.map(({ code, seen }) => [code, seen.length]),
    cases.map(() => [64, 0]),
  );
});
