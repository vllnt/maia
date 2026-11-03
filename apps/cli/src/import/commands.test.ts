import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

import { formatScan } from "./output.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:15:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const nativeId = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const adoptPreviewId = `adopt_${"p".repeat(43)}`;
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
      observed: "not-running",
      orphaned: false,
      sources: ["claude"],
    },
  ],
  method: "discovery.sessions.list",
  since: at,
  sourceErrors: [],
  sources: ["claude"],
  summary: {
    bySource: { claude: 1, codex: 0 },
    excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 0 },
    orphaned: 0,
    total: 1,
  },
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

const capture = (stdin?: string) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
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
    listDiscoveredSessions: answer("listDiscoveredSessions", listResult),
    previewSessionAdopt: answer("previewSessionAdopt", adoptPreview),
    readSessionHistory: answer("readSessionHistory", history),
  } as Partial<CliDependencies> as CliDependencies;
};

const run = (arguments_: readonly string[], stdin?: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: Calls = {};
      const output = capture(stdin);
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
    "claude",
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
      sources: ["claude"],
    },
  ]);
  assert.deepEqual(JSON.parse(output.stdout.join("")), {
    ok: true,
    result: { command: "discovery.sessions.list", result: listResult },
  });
});

void test("import scan passes the running and adoption filters", async () => {
  const running = await run(["import", "scan", "--running", "--not-adopted"]);
  assert.deepEqual(running.calls.listDiscoveredSessions, [
    {
      adopted: "none",
      limit: 50,
      observed: "running",
      sources: ["claude", "codex"],
    },
  ]);
  const adopted = await run(["import", "scan", "--adopted"]);
  assert.deepEqual(adopted.calls.listDiscoveredSessions, [
    { adopted: "only", limit: 50, sources: ["claude", "codex"] },
  ]);
});

void test("import scan names a store whose listing stopped at its bound", () => {
  assert.match(
    formatScan({ ...listResult, truncatedSources: ["codex"] } as never),
    /^truncated\tcodex\tthis page ends where the listing stopped/mu,
  );
  assert.doesNotMatch(
    formatScan({ ...listResult, truncatedSources: [] } as never),
    /^truncated/mu,
  );
});

void test("import scan prints one compact line per session", async () => {
  const { calls, output } = await run(["import", "scan", "--include-content"]);
  assert.deepEqual(calls.listDiscoveredSessions, [
    {
      includeContentFields: true,
      limit: 50,
      sources: ["claude", "codex"],
    },
  ]);
  assert.match(
    output.stdout.join(""),
    new RegExp(`claude:${nativeId}\tended/no-pid-record\tnot-running`, "u"),
  );
});

void test("session adopt --confirm-stdin confirms a piped preview and names the resume", async () => {
  const { calls, output } = await run(
    ["session", "adopt", "--confirm-stdin"],
    JSON.stringify({
      ok: true,
      result: { command: "session.adopt.preview", result: adoptPreview },
    }),
  );
  assert.deepEqual(calls.confirmSessionAdopt, [adoptPreviewId]);
  assert.match(
    output.stdout.join(""),
    /maia session resume session_01 --expected-revision 1/u,
  );
});

void test("session adopt --host-authority previews a host-authority adoption", async () => {
  const adopt = await run([
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "workspace_01",
    "--host-authority",
    "--permission",
    "acceptEdits",
    "--dry-run",
  ]);
  assert.deepEqual(adopt.calls.previewSessionAdopt, [
    {
      executor: "claude-code",
      hostAuthority: true,
      nativeId,
      permission: "acceptEdits",
      workspaceId: "workspace_01",
    },
  ]);
});

void test("session adopt previews and session history reads a native target", async () => {
  const adopt = await run([
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "workspace_01",
    "--dry-run",
  ]);
  assert.deepEqual(adopt.calls.previewSessionAdopt, [
    { executor: "claude-code", nativeId, workspaceId: "workspace_01" },
  ]);
  assert.match(
    adopt.output.stdout.join(""),
    /\| maia session adopt --confirm-stdin/u,
  );
  const read = await run([
    "session",
    "history",
    "read",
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
    "#0\tuser\tFix�it\n#1\ttool:Bash\tBash ls\nnext\t--offset 2\n",
  );
});

[
  ["import"],
  ["import", "scan", "--source", "cursor"],
  ["import", "scan", "--since", "0d"],
  ["import", "scan", "--adopted", "--not-adopted"],
  ["import", "apply", adoptPreviewId],
  ["session", "adopt-confirm", "hold_x"],
  ["session", "adopt", nativeId, "--workspace", "w"],
  ["session", "adopt", `codex:${nativeId}`],
  [
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "w",
    "--permission",
    "acceptEdits",
  ],
  [
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "w",
    "--host-authority",
    "--permission",
    "on-failure",
  ],
  ["session", "history", "read", "claude:x", "--limit", "51"],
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
