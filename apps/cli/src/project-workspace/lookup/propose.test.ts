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
  elapsedMilliseconds: 120,
  limited: false,
  method: "project.discover",
  repositories: [
    {
      name: "app",
      path: "/srv/code/app",
      remote: { host: "github.com", repository: "Example-Org/App" },
    },
    { name: "notes", path: "/srv/code/notes" },
  ],
  roots: [{ path: "/srv/code", state: "scanned" }],
};

const listed = {
  limited: false,
  method: "source-control.repositories.list",
  provider: "github",
  repositories: [
    {
      host: "github.com",
      name: "example-org/app",
      private: true,
      pushedAt: "2026-12-04T09:00:00Z",
    },
    { host: "github.com", name: "example-org/site", private: false },
  ],
  state: "ready",
};

const methodOf = (payload: unknown): unknown =>
  typeof payload === "object" && payload !== null
    ? Reflect.get(payload, "method")
    : undefined;

/** The CLI over a Node that answers discovery and the repository list each with its own answer. */
const run = async (
  argv: readonly string[],
  answers: {
    readonly discover?: ScriptedAnswer;
    readonly list?: ScriptedAnswer;
  },
) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const dependencies = scriptedProjectLookup((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return methodOf(payload) === "project.discover"
      ? (answers.discover ?? { ok: true, result: discovered })
      : (answers.list ?? { ok: true, result: listed });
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

void test("project propose lists the folders and the GitHub repositories, each checkout mapped to its folder", async () => {
  const json = await run(["--json", "project", "propose"], {});
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen.map(methodOf).toSorted(), [
    "project.discover",
    "source-control.repositories.list",
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "project.propose",
    result: {
      folders: discovered.repositories,
      limited: false,
      repositories: [
        { ...listed.repositories[0], path: "/srv/code/app" },
        listed.repositories[1],
      ],
      sourceControl: { limited: false, provider: "github", state: "ready" },
    },
  });
});

void test("project propose sends its text to GitHub and keeps the folders that hold it", async () => {
  const json = await run(["--json", "project", "propose", "--query", "NOTES"], {
    list: { ok: true, result: { ...listed, repositories: [] } },
  });
  assert.equal(json.code, 0);
  assert.ok(
    json.seen.some(
      (payload) =>
        JSON.stringify(payload) ===
        JSON.stringify({
          method: "source-control.repositories.list",
          parameters: { query: "NOTES" },
        }),
    ),
  );
  const output: {
    readonly result: {
      readonly result: { readonly folders: readonly { name: string }[] };
    };
  } = JSON.parse(json.stdout);
  assert.deepEqual(
    output.result.result.folders.map(({ name }) => name),
    ["notes"],
  );
});

void test("project propose prints both lists, and the fix when GitHub is not ready", async () => {
  const human = await run(["project", "propose"], {});
  assert.equal(human.code, 0);
  assert.match(human.stdout, /On this machine/u);
  assert.match(
    human.stdout,
    /app\s+github\.com\/Example-Org\/App\s+\/srv\/code\/app/u,
  );
  assert.match(
    human.stdout,
    /example-org\/app\s+private\s+2026-12-04\s+\/srv\/code\/app/u,
  );
  assert.match(human.stdout, /example-org\/site\s+public\s+-\s+-/u);
  const signedOut = await run(["project", "propose"], {
    list: {
      ok: true,
      result: { ...listed, repositories: [], state: "signed_out" },
    },
  });
  assert.equal(signedOut.code, 0);
  assert.match(
    signedOut.stdout,
    /GitHub is signed_out; maia source-control status names the fix\./u,
  );
});

void test("project propose refuses empty or oversized text and a positional, before it asks the Node", async () => {
  const refused = await Promise.all(
    [
      ["project", "propose", "--query", " "],
      ["project", "propose", "--query", "x".repeat(257)],
      ["project", "propose", "extra"],
    ].map((argv) => run(argv, {})),
  );
  assert.deepEqual(
    refused.map(({ code }) => code !== 0),
    [true, true, true],
  );
  assert.deepEqual(
    refused.flatMap(({ seen }) => seen),
    [],
  );
});

void test("project propose reports the Node's refusal of either read", async () => {
  const refused = await run(["--json", "project", "propose"], {
    list: {
      error: {
        code: "method_not_found",
        message: "This Node does not know the method.",
        retryable: false,
      },
      ok: false,
    },
  });
  assert.notEqual(refused.code, 0);
});
