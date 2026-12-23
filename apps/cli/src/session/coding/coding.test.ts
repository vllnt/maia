import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliIo } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const at = "2026-10-02T12:00:00.000Z";
const worktree = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/workspace_coder",
  setup: "none",
  state: "active",
} as const;
const session = {
  createdAt: at,
  executor: { connectionId: "connection_codex", kind: "codex-cli" },
  id: "session_coder",
  projectId: "project_app",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_coder",
  workspaceRevision: "1",
  worktree,
} as const;
const skills = [{ digest: "c".repeat(64), name: "maia-worker" }] as const;
const receipt = (method: string, revision: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: revision,
    commandId: "command_coder",
    createdAt: at,
    eventCursor: "4",
    method,
    receiptId: `receipt_${method}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: session.id, type: "session" },
    updatedAt: at,
  }) as const;

const diffResult = {
  baseRevision: worktree.baseRevision,
  branch: worktree.branch,
  deletions: 1,
  files: [
    { deletions: 1, insertions: 2, path: "src/app.ts", status: "modified" },
  ],
  insertions: 2,
  method: "session.diff",
  sessionId: session.id,
  totalFiles: 1,
} as const;

const archiveResult = {
  archive: {
    branch: worktree.branch,
    branchRevision: "b".repeat(40),
    pruneAfter: "2026-10-02T13:00:00.000Z",
    snapshot: "committed",
  },
  delivery: "new",
  method: "session.archive",
  receipt: receipt("session.archive", "3"),
  session: {
    ...session,
    revision: "3",
    state: "stopped",
    worktree: { ...worktree, state: "archived" },
  },
} as const;

const retiredResult = {
  delivery: "new",
  method: "session.archive",
  receipt: receipt("session.archive", "3"),
  session: { ...session, revision: "3", state: "stopped", worktree: undefined },
} as const;

const notedResult = {
  ...retiredResult,
  summary: "Shipped the fix.",
  transcriptPath: "/home/ana/.claude/projects/app/abc.jsonl",
} as const;

const runCoding = async (
  argv: readonly string[],
  archived:
    | typeof archiveResult
    | typeof notedResult
    | typeof retiredResult = archiveResult,
) => {
  const calls: (readonly [string, unknown])[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    archiveSession: (input) =>
      Effect.sync(() => {
        calls.push(["archive", input]);
        return { ok: true as const, value: archived };
      }),
    createSession: (input) =>
      Effect.sync(() => {
        calls.push(["create", input]);
        return {
          ok: true as const,
          value: {
            delivery: "new" as const,
            method: "session.create" as const,
            receipt: receipt("session.create", "1"),
            session:
              input.branch === undefined
                ? session
                : {
                    ...session,
                    worktree: { ...worktree, branch: input.branch },
                  },
          },
        };
      }),
    diffSession: (input) =>
      Effect.sync(() => {
        calls.push(["diff", input]);
        return { ok: true as const, value: diffResult };
      }),
    showSession: (sessionId) =>
      Effect.sync(() => {
        calls.push(["show", sessionId]);
        return {
          ok: true as const,
          value: {
            method: "session.show" as const,
            session: { ...session, worktree: { ...worktree, skills } },
          },
        };
      }),
  });
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("session create --base makes a coding Session in its own worktree", async () => {
  const created = await runCoding([
    "session",
    "create",
    "--workspace",
    "workspace_main",
    "--harness",
    "codex-cli",
    "--base",
    "release/1.2",
    "--command-id",
    "command_coder",
  ]);
  assert.equal(created.code, 0);
  assert.deepEqual(created.calls, [
    [
      "create",
      {
        baseRef: "release/1.2",
        commandId: "command_coder",
        executor: "codex-cli",
        workspaceId: "workspace_main",
      },
    ],
  ]);
  assert.equal(
    created.output,
    "session:   session_coder\naccount:   connection_codex\naccess:    write (own worktree)\nworkspace: workspace_coder\nbranch:    maia/workspace_coder\nnext: maia session start session_coder --expected-revision 1\n",
  );
});

void test("session show lists the Skills injected into a coding Session with their digests", async () => {
  const shown = await runCoding(["--json", "session", "show", session.id]);
  assert.equal(shown.code, 0);
  assert.deepEqual(shown.calls, [["show", session.id]]);
  const parsed = JSON.parse(shown.output) as {
    readonly result: {
      readonly result: { readonly session: { readonly worktree: unknown } };
    };
  };
  assert.deepEqual(parsed.result.result.session.worktree, {
    ...worktree,
    skills,
  });
});

void test("session show prints the revision that every Session mutation needs as --expected-revision", async () => {
  const shown = await runCoding(["session", "show", session.id]);
  assert.equal(shown.code, 0);
  assert.deepEqual(shown.calls, [["show", session.id]]);
  assert.equal(
    shown.output,
    `session:   session_coder\nstate:     idle\nrevision:  1\nproject:   project_app\nworkspace: workspace_coder\nharness:   codex-cli\naccess:    write (own worktree)\nupdated:   ${at}\n`,
  );
});

void test("session create --base refuses a reading Session and unsafe refs before transport", async () => {
  const refused = await Promise.all(
    [
      ["--base", "main"],
      ["--harness", "codex-cli", "--base", "../main"],
      ["--harness", "codex-cli", "--base", "--upload-pack=x"],
      ["--harness", "codex-cli", "--base", "main~1"],
    ].map((options) =>
      runCoding([
        "session",
        "create",
        "--workspace",
        "workspace_main",
        ...options,
      ]),
    ),
  );
  assert.deepEqual(
    refused.map((result) => [result.code, result.calls.length]),
    refused.map(() => [64, 0]),
  );
});

void test("session create --base --branch names the worktree's branch and --json shows it", async () => {
  const created = await runCoding([
    "--json",
    "session",
    "create",
    "--workspace",
    "workspace_main",
    "--harness",
    "codex-cli",
    "--base",
    "main",
    "--branch",
    "maia/df-d-x",
    "--command-id",
    "command_coder",
  ]);
  assert.equal(created.code, 0);
  assert.deepEqual(created.calls, [
    [
      "create",
      {
        baseRef: "main",
        branch: "maia/df-d-x",
        commandId: "command_coder",
        executor: "codex-cli",
        workspaceId: "workspace_main",
      },
    ],
  ]);
  const parsed = JSON.parse(created.output) as {
    readonly result: {
      readonly result: { readonly worktree: { readonly branch: string } };
    };
  };
  assert.equal(parsed.result.result.worktree.branch, "maia/df-d-x");
});

void test("session create --branch needs --base and a maia/<name> branch, refused before transport", async () => {
  const shape = /'maia\/<name>'/u;
  const cases: readonly {
    readonly message: RegExp;
    readonly options: readonly string[];
  }[] = [
    {
      message: /needs '--base'/u,
      options: ["--harness", "codex-cli", "--branch", "maia/df-d-x"],
    },
    ...["feature/x", "maia/a..b", "maia/x.lock"].map((branch) => ({
      message: shape,
      options: ["--harness", "codex-cli", "--base", "main", "--branch", branch],
    })),
  ];
  const refused = await Promise.all(
    cases.map(async ({ message, options }) => ({
      message,
      result: await runCoding([
        "session",
        "create",
        "--workspace",
        "workspace_main",
        ...options,
      ]),
    })),
  );
  assert.deepEqual(
    refused.map(({ result }) => [result.code, result.calls.length]),
    refused.map(() => [64, 0]),
  );
  refused.forEach(({ message, result }) => {
    assert.match(result.output, message);
  });
});

void test("session diff sends the Session and --stat, and lists each file", async () => {
  const diffed = await runCoding(["session", "diff", session.id, "--stat"]);
  assert.equal(diffed.code, 0);
  assert.deepEqual(diffed.calls, [
    ["diff", { sessionId: session.id, stat: true }],
  ]);
  assert.equal(
    diffed.output,
    "modified\t+2\t-1\tsrc/app.ts\ntotal\t+2\t-1\t1 files\n",
  );
  const json = await runCoding(["--json", "session", "diff", session.id]);
  assert.deepEqual(json.calls, [
    ["diff", { sessionId: session.id, stat: false }],
  ]);
  assert.deepEqual(JSON.parse(json.output).result, {
    command: "session.diff",
    result: diffResult,
  });
});

void test("session archive retires a Session without a worktree", async () => {
  const retired = await runCoding(
    [
      "session",
      "archive",
      session.id,
      "--expected-revision",
      "2",
      "--command-id",
      "command_archive",
    ],
    retiredResult,
  );
  assert.equal(retired.code, 0);
  assert.equal(
    retired.output,
    "session_coder\tstopped\t3\tno worktree to keep\n",
  );
  const json = await runCoding(
    ["--json", "session", "archive", session.id, "--expected-revision", "2"],
    retiredResult,
  );
  const result = (
    JSON.parse(json.output) as {
      result: { result: Record<string, unknown> };
    }
  ).result.result;
  assert.equal("archive" in result, false);
  assert.equal(result.state, "stopped");
});

void test("session archive sends the caller's summary and transcript path and prints what the receipt kept", async () => {
  const noted = await runCoding(
    [
      "--json",
      "session",
      "archive",
      session.id,
      "--expected-revision",
      "2",
      "--command-id",
      "command_archive",
      "--summary",
      "Shipped the fix.",
      "--transcript",
      "/home/ana/.claude/projects/app/abc.jsonl",
    ],
    notedResult,
  );
  assert.deepEqual(noted.calls, [
    [
      "archive",
      {
        commandId: "command_archive",
        expectedRevision: "2",
        sessionId: session.id,
        summary: "Shipped the fix.",
        transcriptPath: "/home/ana/.claude/projects/app/abc.jsonl",
      },
    ],
  ]);
  const result = (
    JSON.parse(noted.output) as { result: { result: Record<string, unknown> } }
  ).result.result;
  assert.equal(result.summary, "Shipped the fix.");
  assert.equal(
    result.transcriptPath,
    "/home/ana/.claude/projects/app/abc.jsonl",
  );
});

void test("session archive sends the exact compare-and-set input", async () => {
  const archived = await runCoding([
    "session",
    "archive",
    session.id,
    "--expected-revision",
    "2",
    "--command-id",
    "command_archive",
  ]);
  assert.equal(archived.code, 0);
  assert.deepEqual(archived.calls, [
    [
      "archive",
      {
        commandId: "command_archive",
        expectedRevision: "2",
        sessionId: session.id,
      },
    ],
  ]);
  assert.equal(
    archived.output,
    `session_coder\tstopped\t3\tmaia/workspace_coder\tcommitted\tprune after 2026-10-02T13:00:00.000Z\n`,
  );
  const missing = await Promise.all([
    runCoding(["session", "archive", session.id]),
    runCoding(["session", "archive", "--expected-revision", "2"]),
    runCoding(["session", "diff"]),
  ]);
  assert.deepEqual(
    missing.map((result) => [result.code, result.calls.length]),
    missing.map(() => [64, 0]),
  );
});
