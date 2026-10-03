import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import { type ScriptedAnswer, scriptedCall } from "../testing/scripted-node.js";

type Answer = ScriptedAnswer;

const resolved = (id: string, extra: object = {}): Answer => ({
  ok: true,
  result: {
    id,
    kind: id.split("_")[0],
    match: "name",
    method: "reference.resolve",
    outcome: "resolved",
    ...extra,
  },
});

const notFound = (message: string): Answer => ({
  error: { code: "resource_not_found", message, retryable: false },
  ok: false,
});

const parametersOf = (payload: unknown): Readonly<Record<string, unknown>> => {
  const parameters: unknown =
    typeof payload === "object" && payload !== null
      ? Reflect.get(payload, "parameters")
      : undefined;
  return typeof parameters === "object" && parameters !== null
    ? Object.fromEntries(Object.entries(parameters))
    : {};
};

/** The real typed call over a Node that answers each reference.resolve with `answer`. */
const callAnswering = (
  answer: (parameters: Readonly<Record<string, unknown>>) => Answer,
  seen: unknown[],
): NonNullable<CliDependencies["call"]> =>
  scriptedCall((payload) => {
    seen.push(["reference.resolve", parametersOf(payload)]);
    return answer(parametersOf(payload));
  });

const at = "2026-10-03T12:00:00.000Z";
const session = {
  createdAt: at,
  id: "session_full",
  projectId: "project_1",
  revision: "2",
  schemaVersion: 4,
  state: "idle",
  title: "Fix the build",
  updatedAt: at,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;

const run = async (
  argv: readonly string[],
  dependencies: Partial<CliDependencies>,
  io: Partial<CliIo> = {},
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(dependencies as CliDependencies)(
    argv,
    "0.0.0",
    {
      stderr: (text) => stderr.push(text),
      stdout: (text) => stdout.push(text),
      ...io,
    },
  );
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

const showing = (shown: string[]) => ({
  showSession: (sessionId: string) => {
    shown.push(sessionId);
    return Effect.succeed({
      ok: true as const,
      value: { method: "session.show" as const, session },
    });
  },
});

void test("a name or prefix resolves through the Node and the leaf sends the exact ID", async () => {
  const seen: unknown[] = [];
  const shown: string[] = [];
  const call = callAnswering(
    () => resolved("session_full", { label: "Fix the build" }),
    seen,
  );
  const json = await run(["--json", "session", "show", "fix"], {
    call,
    ...showing(shown),
  });
  const human = await run(["session", "show", "3fa9"], {
    call,
    ...showing(shown),
  });
  assert.deepEqual([json.code, human.code], [0, 0]);
  assert.deepEqual(shown, ["session_full", "session_full"]);
  assert.deepEqual(JSON.parse(json.stdout).resolved, [
    {
      argument: "<session-id>",
      id: "session_full",
      kind: "session",
      label: "Fix the build",
      match: "name",
      reference: "fix",
    },
  ]);
  assert.equal(
    human.stderr,
    "<session-id>: session_full (Fix the build) from its name\n",
  );
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "session", reference: "fix" }],
    ["reference.resolve", { kind: "session", reference: "3fa9" }],
  ]);
});

void test("a tagged ID skips resolution; a tagged prefix does not", async () => {
  const seen: unknown[] = [];
  const shown: string[] = [];
  const call = callAnswering(() => resolved("session_full"), seen);
  const full = `session_${"a".repeat(32)}`;
  const exact = await run(["--json", "session", "show", full], {
    call,
    ...showing(shown),
  });
  await run(["--json", "session", "show", "session_3fa9"], {
    call,
    ...showing(shown),
  });
  assert.equal(exact.code, 0);
  assert.equal(JSON.parse(exact.stdout).resolved, undefined);
  assert.deepEqual(shown, [full, "session_full"]);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "session", reference: "session_3fa9" }],
  ]);
});

void test("an ambiguous reference exits 64 listing every candidate and runs nothing", async () => {
  const shown: string[] = [];
  const result = await run(["session", "show", "Fix the build"], {
    call: callAnswering(
      () => ({
        ok: true,
        result: {
          candidates: [
            { id: "session_1", label: "Fix the build" },
            { id: "session_2", label: "Fix the build" },
          ],
          kind: "session",
          method: "reference.resolve",
          outcome: "ambiguous",
        },
      }),
      [],
    ),
    ...showing(shown),
  });
  assert.equal(result.code, 64);
  assert.match(
    result.stderr,
    /'Fix the build' matches 2 Sessions: session_1 \(Fix the build\), session_2 \(Fix the build\)\. Pass <session-id> with a full ID\./u,
  );
  assert.deepEqual(shown, []);
});

void test("a reference that matches nothing reports the Node's error naming the kind", async () => {
  const result = await run(["session", "show", "nothing"], {
    call: callAnswering(() => notFound("No Session matches 'nothing'."), []),
    ...showing([]),
  });
  assert.equal(result.code, 66);
  assert.match(result.stderr, /No Session matches 'nothing'\./u);
});

void test("a Session resolves inside the Project the command names", async () => {
  const seen: unknown[] = [];
  const listed: unknown[] = [];
  const result = await run(
    [
      "--json",
      "session",
      "interaction",
      "list",
      "--session",
      "build",
      "--project",
      "maiaos",
    ],
    {
      call: callAnswering(
        (parameters) =>
          parameters.kind === "project"
            ? resolved("project_1", { label: "maiaos" })
            : resolved("session_full"),
        seen,
      ),
      listInteractions: (input: unknown) => {
        listed.push(input);
        return Effect.succeed({
          ok: true as const,
          value: {
            items: [],
            method: "interaction.list" as const,
            projectId: "project_1",
            sessionId: "session_full",
          },
        });
      },
    },
  );
  assert.equal(result.code, 0);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "project", reference: "maiaos" }],
    [
      "reference.resolve",
      { kind: "session", projectId: "project_1", reference: "build" },
    ],
  ]);
  assert.match(JSON.stringify(listed), /"projectId":"project_1"/u);
  assert.match(JSON.stringify(listed), /"sessionId":"session_full"/u);
});

void test("a missing required scope defaults to the current folder's, sent only to the local Node", async () => {
  const seen: unknown[] = [];
  const listed: unknown[] = [];
  const dependencies = {
    call: callAnswering(
      () => resolved("project_1", { label: "maiaos", match: "path" }),
      seen,
    ),
    listSessions: (input: unknown) => {
      listed.push(input);
      return Effect.succeed({
        ok: true as const,
        value: { items: [], method: "session.list" as const },
      });
    },
  } as Partial<CliDependencies>;
  const local = await run(["--json", "session", "list"], dependencies, {
    cwd: "/src/maiaos/apps",
  });
  assert.equal(local.code, 0);
  assert.deepEqual(JSON.parse(local.stdout).resolved, [
    {
      argument: "--project",
      id: "project_1",
      kind: "project",
      label: "maiaos",
      match: "path",
    },
  ]);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "project", path: "/src/maiaos/apps" }],
  ]);
  assert.match(JSON.stringify(listed), /"projectId":"project_1"/u);
});

void test("without a folder match or a selected Workspace, the command names its scope flags", async () => {
  const result = await run(["session", "list"], {
    call: callAnswering(
      () =>
        notFound(
          "No registered Project contains this folder and no Workspace is selected.",
        ),
      [],
    ),
    listSessions: () => Effect.die(new Error("unexpected")),
  });
  assert.equal(result.code, 64);
  assert.match(
    result.stderr,
    /Pass --project or --all: No registered Project contains this folder/u,
  );
});

void test("an unknown or repeated option is a usage error before any request", async () => {
  const seen: unknown[] = [];
  const call = callAnswering(() => resolved("session_full"), seen);
  const results = await Promise.all([
    run(["session", "show", "fix", "--bogus"], { call, ...showing([]) }),
    run(
      [
        "session",
        "interaction",
        "list",
        "--session",
        "a",
        "--session",
        "b",
        "--project",
        "p",
      ],
      { call },
    ),
  ]);
  assert.deepEqual(
    results.map((result) => result.code),
    [64, 64],
  );
  assert.deepEqual(seen, []);
});
