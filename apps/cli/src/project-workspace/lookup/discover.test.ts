import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedProjectLookup,
} from "../../testing/scripted-node.js";

const discovered = {
  elapsedMilliseconds: 230,
  limited: false,
  method: "project.discover",
  repositories: [
    {
      branch: "main",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      name: "web",
      path: "/srv/code/web",
      remote: { host: "example.com", repository: "team/web" },
    },
    { name: "notes", path: "/srv/code/notes" },
  ],
  roots: [
    { path: "/srv/code", state: "scanned" },
    { path: "/srv/src", state: "missing" },
  ],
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

void test("project discover sends the named folders and prints what the Node found as JSON", async () => {
  const json = await run(
    ["--json", "project", "discover", "/srv/work", "/srv/more"],
    { ok: true, result: discovered },
  );
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "project.discover",
      parameters: { roots: ["/srv/work", "/srv/more"] },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "project.discover",
    result: discovered,
  });
});

void test("project discover prints one row per repository and where it looked", async () => {
  const human = await run(["project", "discover"], {
    ok: true,
    result: { ...discovered, limited: true },
  });
  assert.equal(human.code, 0);
  assert.match(human.stdout, /NAME\s+BRANCH\s+ACTIVITY\s+REMOTE\s+PATH/u);
  assert.match(
    human.stdout,
    /web\s+main\s+2026-12-01\s+example\.com\/team\/web\s+\/srv\/code\/web/u,
  );
  assert.match(human.stdout, /notes\s+-\s+-\s+-\s+\/srv\/code\/notes/u);
  assert.match(
    human.stdout,
    /Looked in \/srv\/code \(scanned\), \/srv\/src \(missing\) in 230 ms\. A bound stopped the search/u,
  );
  const none = await run(["project", "discover"], {
    ok: true,
    result: { ...discovered, repositories: [] },
  });
  assert.match(
    none.stdout,
    /No Git repository found that is not a Project yet\./u,
  );
});

void test("project discover refuses a relative folder and more than eight, before it asks the Node", async () => {
  const relative = await run(["project", "discover", "code"], {
    ok: true,
    result: discovered,
  });
  assert.notEqual(relative.code, 0);
  assert.match(relative.stderr, /absolute path on the Node's machine/u);
  const many = await run(
    [
      "project",
      "discover",
      ...Array.from({ length: 9 }, (_, index) => `/srv/${String(index)}`),
    ],
    { ok: true, result: discovered },
  );
  assert.notEqual(many.code, 0);
  assert.deepEqual([...relative.seen, ...many.seen], []);
});
