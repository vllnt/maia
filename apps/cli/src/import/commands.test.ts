import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:15:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const nativeId = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const adoptPreviewId = `adopt_${"p".repeat(43)}`;
const importPreviewId = `t3import_${"q".repeat(43)}`;
const receipt = (method: string, type: string, id: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "7",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id, type },
  updatedAt: at,
});
const listResult = {
  groups: [
    {
      kind: "repository",
      lastActivityAt: at,
      repository: {
        gitCommonDirectory: "/work/app/.git",
        rootPath: "/work/app",
      },
      sessionCount: 1,
    },
  ],
  groupsTruncated: false,
  includesContentFields: false,
  items: [
    {
      cwd: "/work/app",
      executor: "claude-code",
      lastActivityAt: at,
      liveness: "ended",
      livenessEvidence: "no-pid-record",
      nativeId,
      orphaned: false,
      sources: ["claude"],
    },
  ],
  method: "discovery.sessions.list",
  since: at,
  sourceErrors: [],
  sources: ["claude", "t3"],
  summary: {
    bySource: { claude: 1, codex: 0, t3: 0 },
    excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 0, t3Unverified: 0 },
    inSeveralSources: 0,
    orphaned: 0,
    total: 1,
  },
};
const importPreview = {
  actorId: "actor_local_user",
  commandId: "command_02",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  keybindings: { entries: [], present: true, total: 3 },
  method: "import.t3.preview",
  previewId: importPreviewId,
  projects: [
    {
      action: "register",
      archivedThreadCount: 0,
      name: "App",
      pinnedThreadCount: 0,
      rootPath: "/work/app",
      scripts: [
        { command: "pnpm dev", name: "Dev", runOnWorktreeCreate: false },
      ],
      scriptsTruncated: false,
      t3ProjectId: "t3_app",
      threadCount: 2,
    },
  ],
  t3SchemaVersion: 54,
};
const adoptPreview = {
  actorId: "actor_local_user",
  attestEnded: false,
  commandId: "command_03",
  connectionId: "connection_01",
  executor: "claude-code",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  lastActivityAt: at,
  liveness: "ended",
  livenessEvidence: "no-pid-record",
  method: "session.adopt.preview",
  nativeId,
  previewId: adoptPreviewId,
  projectId: "project_01",
  workingDirectory: "/work/app",
  workingDirectoryOrigin: "original",
  workspaceId: "workspace_01",
};
const adopted = {
  actorId: "actor_local_user",
  adoption: {
    connectionId: "connection_01",
    executor: "claude-code",
    nativeId,
    workingDirectory: "/work/app",
    workingDirectoryOrigin: "original",
  },
  commandId: "command_03",
  delivery: "new",
  inputDigest: digest,
  method: "session.adopt.confirm",
  receipt: receipt("session.adopt.confirm", "session", "session_01"),
  session: {
    createdAt: at,
    executor: { connectionId: "connection_01", kind: "claude-code" },
    id: "session_01",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "stopped",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
};
const history = {
  executor: "claude-code",
  messages: [
    { index: 0, role: "user", text: "Fix\tit", truncated: false },
    {
      index: 1,
      role: "tool",
      text: "Bash ls",
      toolName: "Bash",
      truncated: false,
    },
  ],
  method: "session.history.read",
  nativeId,
  nextOffset: 2,
  offset: 0,
};

const capture = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

type Calls = Record<string, unknown[]>;

const recording = (calls: Calls) => {
  const answer = (name: string, value: unknown) => (input: unknown) =>
    Effect.sync(() => {
      calls[name] = [...(calls[name] ?? []), input];
      return { ok: true, value };
    });
  return {
    confirmSessionAdopt: answer("confirmSessionAdopt", adopted),
    confirmT3Import: answer("confirmT3Import", {}),
    listDiscoveredSessions: answer("listDiscoveredSessions", listResult),
    previewSessionAdopt: answer("previewSessionAdopt", adoptPreview),
    previewT3Import: answer("previewT3Import", importPreview),
    readSessionHistory: answer("readSessionHistory", history),
  } as Partial<CliDependencies> as CliDependencies;
};

const run = (arguments_: readonly string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: Calls = {};
      const output = capture();
      const code = yield* makeCli(recording(calls))(
        arguments_,
        "0.0.0",
        output.io,
      );
      return { calls, code, output };
    }),
  );

void test("import scan lists metadata and creates no preview", async () => {
  const { calls, code, output } = await run([
    "--json",
    "import",
    "scan",
    "--source",
    "claude,t3",
    "--since",
    "14d",
    "--root",
    "/work",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(calls.listDiscoveredSessions, [
    {
      limit: 50,
      roots: ["/work"],
      sinceDays: 14,
      sources: ["claude", "t3"],
    },
  ]);
  assert.equal(calls.previewT3Import, undefined);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "discovery.sessions.list", result: listResult },
  });
});

void test("import scan prints one compact line per session", async () => {
  const { calls, output } = await run(["import", "scan", "--include-content"]);
  assert.deepEqual(calls.listDiscoveredSessions, [
    {
      includeContentFields: true,
      limit: 50,
      sources: ["claude", "codex", "t3"],
    },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(`claude:${nativeId}\tended/no-pid-record`, "u"),
  );
});

void test("import t3 previews with untrusted scripts and import apply confirms", async () => {
  const preview = await run(["import", "t3", "--project", "t3_app,t3_web"]);
  assert.deepEqual(preview.calls.previewT3Import, [
    { projectIds: ["t3_app", "t3_web"] },
  ]);
  const text = preview.output.stdout.join("");
  assert.match(text, /untrusted-script\tDev\tpnpm dev/u);
  assert.match(text, new RegExp(`maia import apply ${importPreviewId}`, "u"));
  const applied = await run(["--json", "import", "apply", importPreviewId]);
  assert.deepEqual(applied.calls.confirmT3Import, [importPreviewId]);
});

void test("session adopt-confirm confirms an adoption and names the resume", async () => {
  const { calls, output } = await run([
    "session",
    "adopt-confirm",
    adoptPreviewId,
  ]);
  assert.deepEqual(calls.confirmSessionAdopt, [adoptPreviewId]);
  assert.match(
    output.stdout.join(""),
    /maia session resume session_01 --expected-revision 1/u,
  );
});

void test("session adopt previews and session history reads a native target", async () => {
  const adopt = await run([
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "workspace_01",
  ]);
  assert.deepEqual(adopt.calls.previewSessionAdopt, [
    { executor: "claude-code", nativeId, workspaceId: "workspace_01" },
  ]);
  assert.match(
    adopt.output.stdout.join(""),
    /maia session adopt-confirm adopt_/u,
  );
  const read = await run([
    "session",
    "history",
    `claude:${nativeId}`,
    "--limit",
    "2",
  ]);
  assert.deepEqual(read.calls.readSessionHistory, [
    {
      limit: 2,
      target: { executor: "claude-code", kind: "native", nativeId },
    },
  ]);
  assert.equal(
    read.output.stdout.join(""),
    "#0\tuser\tFix it\n#1\ttool:Bash\tBash ls\nnext\t--offset 2\n",
  );
});

[
  ["import"],
  ["import", "scan", "--source", "cursor"],
  ["import", "scan", "--since", "0d"],
  ["import", "apply", "hold_x"],
  ["import", "apply", adoptPreviewId],
  ["session", "adopt-confirm", importPreviewId],
  ["session", "adopt", nativeId, "--workspace", "w"],
  ["session", "adopt", `codex:${nativeId}`],
  ["session", "history", "claude:x", "--limit", "51"],
].forEach((arguments_) => {
  void test(`rejects '${arguments_.join(" ")}' before transport`, async () => {
    const { calls, code, output } = await run(["--json", ...arguments_]);
    assert.equal(code, 64);
    assert.deepEqual(calls, {});
    assert.equal(
      (JSON.parse(output.stderr.join("")) as { error: { code: string } }).error
        .code,
      "invalid_argument",
    );
  });
});
