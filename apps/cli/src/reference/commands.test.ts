import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import { scriptedCall } from "../testing/scripted-node.js";

const answering = (value: unknown, seen: unknown[]) =>
  scriptedCall((payload) => {
    seen.push(payload);
    return { ok: true, result: value };
  });

const run = async (
  argv: readonly string[],
  call: NonNullable<CliDependencies["call"]>,
  cwd?: string,
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli({ call } as CliDependencies)(argv, "0.0.0", {
    ...(cwd === undefined ? {} : { cwd }),
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("reference resolve prints the exact ID, or every candidate", async () => {
  const seen: unknown[] = [];
  const one = await run(
    ["reference", "resolve", "session", "Fix the build"],
    answering(
      {
        id: "session_1",
        kind: "session",
        label: "Fix the build",
        match: "name",
        method: "reference.resolve",
        outcome: "resolved",
      },
      seen,
    ),
  );
  const many = await run(
    ["reference", "resolve", "workspace", "main"],
    answering(
      {
        candidates: [
          { id: "workspace_1", label: "main" },
          { id: "workspace_2", label: "main" },
        ],
        kind: "workspace",
        method: "reference.resolve",
        outcome: "ambiguous",
      },
      seen,
    ),
  );
  assert.deepEqual(
    [one.code, one.stdout, many.code, many.stdout],
    [
      0,
      "session_1\tFix the build\n",
      0,
      "workspace_1\tmain\nworkspace_2\tmain\n",
    ],
  );
  assert.deepEqual(seen, [
    {
      method: "reference.resolve",
      parameters: { kind: "session", reference: "Fix the build" },
    },
    {
      method: "reference.resolve",
      parameters: { kind: "workspace", reference: "main" },
    },
  ]);
});

void test("reference resolve without a reference sends this folder to the local Node only", async () => {
  const seen: unknown[] = [];
  const value = {
    id: "project_1",
    kind: "project",
    label: "maiaos",
    match: "path",
    method: "reference.resolve",
    outcome: "resolved",
  };
  const local = await run(
    ["--json", "reference", "resolve", "project"],
    answering(value, seen),
    "/src/maiaos",
  );
  assert.deepEqual(JSON.parse(local.stdout), {
    ok: true,
    result: { command: "reference.resolve", result: value },
  });
  assert.deepEqual(seen, [
    {
      method: "reference.resolve",
      parameters: { kind: "project", path: "/src/maiaos" },
    },
  ]);
});

void test("reference resolve names the kinds it takes", async () => {
  const result = await run(
    ["reference", "resolve", "turn", "x"],
    answering({}, []),
  );
  assert.equal(result.code, 64);
  assert.match(
    result.stderr,
    /connection, container, project, session or workspace/u,
  );
});
