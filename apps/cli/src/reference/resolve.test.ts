import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect } from "effect";

import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import { type ScriptedAnswer, scriptedCall } from "../testing/scripted-node.js";

import { resolveLeafArguments, workingFolder } from "./resolve.js";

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

void test("only a full ID skips resolution; a tagged prefix or tagged name goes to the Node", async () => {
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
  await run(["--json", "session", "show", "session_notes"], {
    call,
    ...showing(shown),
  });
  assert.equal(exact.code, 0);
  assert.equal(JSON.parse(exact.stdout).resolved, undefined);
  assert.deepEqual(shown, [full, "session_full", "session_full"]);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "session", reference: "session_3fa9" }],
    ["reference.resolve", { kind: "session", reference: "session_notes" }],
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

const listing = (listed: unknown[]) =>
  ({
    listSessions: (input: unknown) => {
      listed.push(input);
      return Effect.succeed({
        ok: true as const,
        value: { items: [], method: "session.list" as const },
      });
    },
  }) as Partial<CliDependencies>;

void test("an inline --option=value reference is resolved and rewritten in place", async () => {
  const seen: unknown[] = [];
  const listed: unknown[] = [];
  const result = await run(["--json", "session", "list", "--project=maiaos"], {
    call: callAnswering(() => resolved("project_1", { label: "maiaos" }), seen),
    ...listing(listed),
  });
  assert.equal(result.code, 0);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "project", reference: "maiaos" }],
  ]);
  assert.match(JSON.stringify(listed), /"projectId":"project_1"/u);
});

void test("a defaulted scope narrows a later name and goes before --", async () => {
  const seen: unknown[] = [];
  const listed: unknown[] = [];
  const result = await run(
    ["--json", "session", "interaction", "list", "--session", "build"],
    {
      call: callAnswering(
        (parameters) =>
          parameters.kind === "project"
            ? resolved("project_1", { match: "path" })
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
    { cwd: "/src/app" },
  );
  assert.equal(result.code, 0);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "project", path: "/src/app" }],
    [
      "reference.resolve",
      { kind: "session", projectId: "project_1", reference: "build" },
    ],
  ]);
});

void test("repeated positionals resolve once each, a repeated reference costs one request", async () => {
  const seen: unknown[] = [];
  const observed: unknown[] = [];
  const result = await run(
    ["--json", "session", "observe", "build", "docs", "build"],
    {
      call: callAnswering(
        (parameters) =>
          resolved(
            parameters.reference === "build" ? "session_1" : "session_2",
          ),
        seen,
      ),
      observeSessions: (input: unknown) => {
        observed.push(input);
        return Effect.die(new Error("stop here"));
      },
    },
  );
  assert.notEqual(result.code, 0);
  assert.deepEqual(seen, [
    ["reference.resolve", { kind: "session", reference: "build" }],
    ["reference.resolve", { kind: "session", reference: "docs" }],
  ]);
  assert.match(
    JSON.stringify(observed),
    /"sessionIds":\["session_1","session_2","session_1"\]/u,
  );
});

void test("a compare-and-set guard is never resolved and an extra positional is not a reference", async () => {
  const seen: unknown[] = [];
  const call = callAnswering(() => resolved("session_full"), seen);
  await run(
    [
      "--json",
      "workspace",
      "select",
      "main",
      "--project",
      `project_${"d".repeat(32)}`,
      "--repository",
      "repository_1",
      "--expected-active-workspace-id",
      "previous",
      "--expected-active-context-revision",
      "1",
      "--expected-workspace-revision",
      "1",
      "--expected-context-revision",
      "1",
    ],
    { call, selectWorkspace: () => Effect.die(new Error("stop here")) },
  );
  await run(["--json", "session", "show", "a", "b"], { call, ...showing([]) });
  assert.deepEqual(seen, [
    [
      "reference.resolve",
      {
        kind: "workspace",
        projectId: `project_${"d".repeat(32)}`,
        reference: "main",
      },
    ],
    ["reference.resolve", { kind: "session", reference: "a" }],
  ]);
});

void test("an answer of another kind is refused and labels are made terminal-safe", async () => {
  const foreign = await run(["session", "show", "x"], {
    call: callAnswering(() => resolved("project_1"), []),
    ...showing([]),
  });
  const shown: string[] = [];
  const unsafe = await run(["session", "show", "x"], {
    call: callAnswering(
      () => resolved("session_full", { label: "evil\u001B]0;title" }),
      [],
    ),
    ...showing(shown),
  });
  assert.equal(foreign.code, 70);
  assert.match(foreign.stderr, /another kind of resource/u);
  assert.equal(unsafe.code, 0);
  assert.equal(unsafe.stderr.includes("\u001B"), false);
});

void test("the working folder is none once it no longer exists", () => {
  const before = process.cwd();
  const gone = mkdtempSync(join(tmpdir(), "maia-cwd-"));
  try {
    process.chdir(gone);
    rmSync(gone, { recursive: true });
    assert.equal(workingFolder(), undefined);
    assert.equal(workingFolder("/given"), "/given");
  } finally {
    process.chdir(before);
  }
});

const full = (kind: string, digit: string) => `${kind}_${digit.repeat(32)}`;

void test("an inline --session= and an inline full ID are rewritten in place, a value may start with -", async () => {
  const seen: unknown[] = [];
  const listed: unknown[] = [];
  const project = full("project", "d");
  const result = await run(
    [
      "--json",
      "session",
      "interaction",
      "list",
      "--session=-build",
      `--project=${project}`,
    ],
    {
      call: callAnswering(() => resolved("session_full"), seen),
      listInteractions: (input: unknown) => {
        listed.push(input);
        return Effect.succeed({
          ok: true as const,
          value: {
            items: [],
            method: "interaction.list" as const,
            projectId: project,
            sessionId: "session_full",
          },
        });
      },
    },
  );
  assert.equal(result.code, 0);
  assert.deepEqual(seen, [
    [
      "reference.resolve",
      { kind: "session", projectId: project, reference: "-build" },
    ],
  ]);
  assert.match(JSON.stringify(listed), /"sessionId":"session_full"/u);
});

void test("a defaulted scope goes before -- and a token after -- is no option", async () => {
  const outcome = await Effect.runPromise(
    resolveLeafArguments({
      context: {
        dependencies: {
          call: callAnswering(
            () => resolved("workspace_1", { match: "path" }),
            [],
          ),
        } as CliDependencies,
        io: { stderr: (text) => text.length, stdout: (text) => text.length },
        json: true,
        version: "0.0.0",
      },
      cwd: "/src/app",
      tokens: ["--", "ls", "--workspace", "other"],
      usage: "demo run --workspace <workspace-id> -- <command>...",
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.deepEqual(outcome.ok ? outcome.tokens : [], [
    "--workspace",
    "workspace_1",
    "--",
    "ls",
    "--workspace",
    "other",
  ]);
});

void test("session adopt previews in the folder's Workspace; its confirmation asks for none", async () => {
  const seen: unknown[] = [];
  const call = callAnswering(
    () => resolved("workspace_1", { match: "path" }),
    seen,
  );
  await run(
    ["--json", "session", "adopt", "codex:019a", "--dry-run"],
    { call, previewSessionAdopt: () => Effect.die(new Error("stop here")) },
    { cwd: "/src/app" },
  );
  await run(["--json", "session", "adopt", "--confirm-stdin"], {
    call,
    confirmSessionAdopt: () => Effect.die(new Error("stop here")),
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], [
    "reference.resolve",
    { kind: "workspace", path: "/src/app" },
  ]);
});

void test("a missing or ambiguous Workspace default falls back to the Project where the command takes one", async () => {
  const created: unknown[] = [];
  const answers = (workspace: Answer) =>
    callAnswering(
      (parameters) =>
        parameters.kind === "workspace"
          ? workspace
          : resolved("project_1", { match: "path" }),
      [],
    );
  const create = {
    createSession: (input: unknown) => {
      created.push(input);
      return Effect.die(new Error("stop here"));
    },
    planSessions: (input: unknown) => {
      created.push(input);
      return Effect.die(new Error("stop here"));
    },
  } as Partial<CliDependencies>;
  const ambiguous: Answer = {
    ok: true,
    result: {
      candidates: [{ id: "workspace_1" }, { id: "workspace_2" }],
      kind: "workspace",
      method: "reference.resolve",
      outcome: "ambiguous",
    },
  };
  const fromAmbiguous = await run(
    ["session", "create", "--executor", "codex-cli", "--message", "go"],
    { call: answers(ambiguous), ...create },
  );
  const fromMissing = await run(
    ["session", "create", "--executor", "codex-cli", "--message", "go"],
    {
      call: answers(notFound("No registered Workspace contains this folder.")),
      ...create,
    },
  );
  const workspaceOnly = await run(["terminal", "list"], {
    call: answers(ambiguous),
  });
  assert.match(
    fromAmbiguous.stderr,
    /^--project: project_1 from the current folder\n/u,
  );
  assert.match(
    fromMissing.stderr,
    /^--project: project_1 from the current folder\n/u,
  );
  assert.equal(workspaceOnly.code, 64);
  assert.match(
    workspaceOnly.stderr,
    /The default --workspace matches 2 Workspaces/u,
  );
});

void test("a Node failure other than no default is reported with its own exit code", async () => {
  const result = await run(["session", "list"], {
    call: callAnswering(
      () => ({
        error: {
          code: "role_denied",
          message: "This credential does not allow reference.resolve.",
          retryable: false,
        },
        ok: false,
      }),
      [],
    ),
  });
  assert.equal(result.code, 77);
  assert.match(result.stderr, /does not allow reference.resolve/u);
});

void test("a Windows folder is not sent; the Node uses the selection", () => {
  assert.equal(workingFolder("C:\\Users\\me"), undefined);
  assert.equal(workingFolder("/Users/me"), "/Users/me");
});

void test("an attached command takes its IDs as typed: no lookup", async () => {
  const seen: unknown[] = [];
  await run(
    [
      "--json",
      "session",
      "message",
      "send",
      "--session",
      "recipient",
      "--attached",
      "--subject",
      "s",
      "--body-stdin",
    ],
    {
      call: callAnswering(() => resolved("session_full"), seen),
      sendAttachedSessionMessage: () => Effect.die(new Error("stop here")),
    },
  );
  assert.deepEqual(seen, []);
});
