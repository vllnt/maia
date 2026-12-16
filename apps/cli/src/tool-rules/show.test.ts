import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

const SHOWN = {
  method: "project.tool-rules.show",
  projectId: "project_1",
  rules: [
    { action: "deny", kind: "command", prefix: "git push --force" },
    { action: "allow", kind: "file_change", path: "src/**" },
  ],
  source: "file",
} as const;

const run = async (argv: readonly string[], answer?: ScriptedAnswer) => {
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
        return answer ?? { ok: true, result: SHOWN };
      }),
    }),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, seen, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("project tool-rules show asks the Node once and prints its answer as JSON", async () => {
  const shown = await run([
    "--json",
    "project",
    "tool-rules",
    "show",
    "project_1",
  ]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.seen, [
    ["project.tool-rules.show", { projectId: "project_1" }],
  ]);
  assert.deepEqual(JSON.parse(shown.stdout), {
    ok: true,
    result: { command: "project.tool-rules.show", result: SHOWN },
  });
});

void test("project tool-rules show prints each rule with its number, first match first", async () => {
  const shown = await run(["project", "tool-rules", "show", "project_1"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(shown.stdout.split("\n"), [
    "1\tdeny\tcommand\tgit push --force",
    "2\tallow\tfile_change\tsrc/**",
    "",
  ]);
});

void test("project tool-rules show says a Project without a rules file leaves every request to a person", async () => {
  const shown = await run(["project", "tool-rules", "show", "project_1"], {
    ok: true,
    result: { ...SHOWN, rules: [], source: "none" },
  });
  assert.equal(shown.code, 0, shown.stderr);
  assert.equal(
    shown.stdout,
    "No .maia/tool-rules.json: every request goes to a person.\n",
  );
});

void test("project tool-rules show takes exactly one Project ID", async () => {
  const refused = await run(["project", "tool-rules", "show"]);
  assert.notEqual(refused.code, 0);
  assert.deepEqual(refused.seen, []);
});
