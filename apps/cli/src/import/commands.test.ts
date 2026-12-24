import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after } from "node:test";

import { Effect } from "effect";
import * as Stream from "effect/Stream";

import { readBoundedStdin } from "../command-line/input/index.js";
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
    { index: 2, role: "compaction", text: "", truncated: false },
  ],
  method: "session.history.read",
  nativeId,
  nextOffset: 3,
  offset: 0,
};

const capture = (stdin?: string) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    ...(stdin === undefined
      ? {}
      : {
          stdin: (request) =>
            readBoundedStdin(
              Stream.make(new TextEncoder().encode(stdin)),
              request,
            ),
        }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const foundHistory = {
  matches: [
    {
      after: " again",
      before: "",
      match: "Build failed",
      messageIndex: 51,
      start: 0,
    },
  ],
  method: "session.history.search",
  offset: 1,
  sessionId: "session_01",
  total: 3,
} as const;

type Calls = Record<string, unknown[]>;

/** The role, labels and title a preview echoes from its request. */
const managerFields = (input: unknown) =>
  typeof input === "object" && input !== null
    ? Object.fromEntries(
        Object.entries(input).filter(([key]) =>
          ["labels", "role", "title"].includes(key),
        ),
      )
    : {};

const withManagerFields = (preview: unknown, input: unknown) =>
  typeof preview === "object" && preview !== null
    ? { ...preview, ...managerFields(input) }
    : preview;

type Doubles = {
  readonly confirm?: unknown;
  readonly failure?: { code: string; message: string; retryable: boolean };
  readonly preview?: unknown;
};

const recording = (
  calls: Calls,
  { confirm = adopted, failure, preview = adoptPreview }: Doubles = {},
) => {
  const answer = (name: string, value: unknown) => (input: unknown) =>
    Effect.sync(() => {
      calls[name] = [...(calls[name] ?? []), input];
      return { ok: true, value };
    });
  return {
    confirmSessionAdopt:
      failure === undefined
        ? answer("confirmSessionAdopt", confirm)
        : (input: unknown) =>
            Effect.sync(() => {
              calls.confirmSessionAdopt = [
                ...(calls.confirmSessionAdopt ?? []),
                input,
              ];
              return { error: failure, ok: false };
            }),
    listDiscoveredSessions: answer("listDiscoveredSessions", listResult),
    previewSessionAdopt: (input: unknown) =>
      answer("previewSessionAdopt", withManagerFields(preview, input))(input),
    readSessionHistory: answer("readSessionHistory", history),
    searchSessionHistory: answer("searchSessionHistory", foundHistory),
  } as Partial<CliDependencies> as CliDependencies;
};

const run = (
  arguments_: readonly string[],
  stdin?: string,
  doubles?: Doubles,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: Calls = {};
      const output = capture(stdin);
      const code = yield* makeCli(recording(calls, doubles))(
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
  assert.deepEqual(calls.confirmSessionAdopt, [
    { inputDigest: digest, previewId: adoptPreviewId },
  ]);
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

void test("session adopt --role orchestrator --label previews a manager adoption and refuses a comma or a bad role", async () => {
  const adopt = await run([
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "workspace_01",
    "--role",
    "orchestrator",
    "--label",
    "owner=ana",
    "--label",
    "lane=main",
    "--name",
    "Lead",
    "--dry-run",
  ]);
  assert.deepEqual(adopt.calls.previewSessionAdopt, [
    {
      executor: "claude-code",
      labels: { lane: "main", owner: "ana" },
      nativeId,
      role: "orchestrator",
      title: "Lead",
      workspaceId: "workspace_01",
    },
  ]);
  const shown = adopt.output.stdout.join("");
  assert.match(shown, /\trole orchestrator\t/u);
  assert.match(shown, /\tlabels owner=ana,lane=main\t/u);
  assert.match(shown, /\ttitle Lead\n/u);
  const base = [
    "session",
    "adopt",
    `claude:${nativeId}`,
    "--workspace",
    "workspace_01",
    "--dry-run",
  ];
  const refused = await Promise.all([
    run([...base, "--label", "owner=a,lane=b"]),
    run([...base, "--role", "boss"]),
    run([...base, "--title", "a", "--name", "b"]),
  ]);
  assert.deepEqual(
    refused.map((result) => [result.code, result.calls.previewSessionAdopt]),
    [
      [64, undefined],
      [64, undefined],
      [64, undefined],
    ],
  );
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
    "#0\tuser\tFix�it\n#1\ttool:Bash\tBash ls\n#2\tcompaction\t\nnext\t--offset 3\n",
  );
});

void test("session history search takes literal text and shows the next offset", async () => {
  const searched = await run([
    "session",
    "history",
    "search",
    "session_01",
    "build",
    "failed",
    "--offset",
    "1",
    "--limit",
    "1",
  ]);
  assert.deepEqual(searched.calls.searchSessionHistory, [
    { limit: 1, offset: 1, query: "build failed", sessionId: "session_01" },
  ]);
  assert.equal(
    searched.output.stdout.join(""),
    "2 of 3\t51:0\tBuild failed again\nMore: --offset 2\n",
  );
});

void test("session history search accepts a literal option and large continuation offset", async () => {
  const searched = await run([
    "session",
    "history",
    "search",
    "session_01",
    "--offset",
    "10000001",
    "--",
    "--verbose",
  ]);
  assert.deepEqual(searched.calls.searchSessionHistory, [
    {
      limit: 20,
      offset: 10_000_001,
      query: "--verbose",
      sessionId: "session_01",
    },
  ]);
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

const alreadyAdopted = {
  alreadyAdopted: { sessionId: "session_held" },
  executor: "claude-code",
  method: "session.adopt.preview",
  nativeId,
};

void test("session adopt keeps its refusal for a session a Maia Session holds", async () => {
  const { code, output } = await run(
    [
      "--json",
      "session",
      "adopt",
      `claude:${nativeId}`,
      "--workspace",
      "w",
      "--dry-run",
    ],
    undefined,
    { preview: alreadyAdopted },
  );
  assert.equal(code, 70);
  const error = (
    JSON.parse(output.stderr.join("")) as {
      error: { code: string; message: string };
    }
  ).error;
  assert.equal(error.code, "adoption_refused");
  assert.equal(
    error.message,
    "Maia Session session_held already adopted this session.",
  );
});

const ATTACH = [
  "session",
  "attach",
  "--runtime",
  "claude-code",
  "--external-id",
  nativeId,
] as const;
const readOnlyPreview = {
  ...adoptPreview,
  liveness: "live",
  livenessEvidence: "pid-record",
  writer: "external",
};
const readOnlyAttached = {
  ...adopted,
  adoption: { ...adopted.adoption, writer: "external" },
};

void test("session attach names a native session by runtime and id and needs no Workspace", async () => {
  const attach = await run([...ATTACH, "--cwd", "/work/app", "--dry-run"]);
  assert.equal(attach.code, 0, attach.output.stderr.join(""));
  assert.deepEqual(attach.calls.previewSessionAdopt, [
    { attach: true, cwd: "/work/app", executor: "claude-code", nativeId },
  ]);
  assert.equal(attach.calls.confirmSessionAdopt, undefined);
  const relative = await run([...ATTACH, "--cwd", "app", "--dry-run"]);
  assert.deepEqual(relative.calls.previewSessionAdopt, [
    {
      attach: true,
      cwd: resolve(process.cwd(), "app"),
      executor: "claude-code",
      nativeId,
    },
  ]);
});

void test("session attach shows a session another driver holds as read-only before and after it confirms", async () => {
  const preview = await run([...ATTACH, "--dry-run"], undefined, {
    preview: readOnlyPreview,
  });
  const previewText = preview.output.stdout.join("");
  assert.match(previewText, /^attach claude:/u);
  assert.match(previewText, /read-only \(another driver holds it\)/u);
  assert.match(previewText, /maia session attach --confirm-stdin/u);
  const confirm = await run(
    ["session", "attach", "--confirm-stdin"],
    JSON.stringify({
      ok: true,
      result: { command: "session.adopt.preview", result: readOnlyPreview },
    }),
    { confirm: readOnlyAttached },
  );
  assert.deepEqual(confirm.calls.confirmSessionAdopt, [
    { inputDigest: digest, previewId: adoptPreviewId },
  ]);
  const confirmText = confirm.output.stdout.join("");
  assert.match(confirmText, /^attached\tsession_01\t/u);
  assert.match(confirmText, /maia session detach session_01/u);
  assert.equal(confirmText.includes("session resume"), false);
});

void test("session attach of an ended session names the resume", async () => {
  const { calls, output } = await run([...ATTACH, "--yes"]);
  assert.equal(calls.previewSessionAdopt?.length, 1);
  assert.deepEqual(calls.confirmSessionAdopt, [
    { inputDigest: digest, previewId: adoptPreviewId },
  ]);
  assert.match(
    output.stdout.join(""),
    /maia session resume session_01 --expected-revision 1/u,
  );
});

[
  ["session", "attach", "--runtime", "claude-code", "--dry-run"],
  ["session", "attach", "--external-id", nativeId, "--dry-run"],
  ["session", "attach", "--runtime", "other", "--external-id", nativeId],
  [...ATTACH, "--permission", "acceptEdits", "--dry-run"],
  [...ATTACH, "--after", "epoch:1", "--dry-run"],
  [...ATTACH, "--dry-run", "--yes"],
].forEach((arguments_) => {
  void test(`rejects '${arguments_.join(" ")}' before transport`, async () => {
    const { calls, code } = await run(["--json", ...arguments_]);
    assert.equal(code, 64);
    assert.deepEqual(calls, {});
  });
});

const manifestDirectories: string[] = [];

after(async () => {
  await Promise.all(
    manifestDirectories.map((directory) =>
      rm(directory, { force: true, recursive: true }),
    ),
  );
});

const manifestFile = async (entries: readonly object[]) => {
  const directory = await mkdtemp(join(tmpdir(), "maia-import-cli-"));
  manifestDirectories.push(directory);
  const file = join(directory, "sessions.json");
  await writeFile(file, JSON.stringify({ entries }));
  return file;
};

void test("session import --dry-run previews every entry and confirms none", async () => {
  const file = await manifestFile([
    { harness: "claude-code", nativeId, workspaceId: "workspace_01" },
  ]);
  const { calls, code, output } = await run([
    "--json",
    "session",
    "import",
    "--from",
    file,
    "--dry-run",
  ]);
  assert.equal(code, 0);
  assert.equal(calls.previewSessionAdopt?.length, 1);
  assert.equal(calls.confirmSessionAdopt, undefined);
  const result = (
    JSON.parse(output.stdout.join("")) as {
      result: {
        command: string;
        result: {
          entries: { outcome: string; previewId: string }[];
          method: string;
        };
      };
    }
  ).result;
  assert.equal(result.command, "session.import");
  assert.equal(result.result.method, "session.import.preview");
  assert.deepEqual(
    result.result.entries.map((e) => [e.outcome, e.previewId]),
    [["adopt", adoptPreviewId]],
  );
});

void test("session import --dry-run shows a title, labels and role only when an entry sets them", async () => {
  const file = await manifestFile([
    {
      harness: "claude-code",
      labels: { lane: "import", owner: "alice" },
      nativeId,
      role: "orchestrator",
      title: "Import lead",
      workspaceId: "workspace_01",
    },
  ]);
  const plain = await manifestFile([
    { harness: "claude-code", nativeId, workspaceId: "workspace_01" },
  ]);
  const shown = await run(["session", "import", "--from", file, "--dry-run"]);
  const unset = await run(["session", "import", "--from", plain, "--dry-run"]);
  assert.equal(shown.code, 0);
  assert.match(shown.output.stdout.join(""), /\trole orchestrator\t/u);
  assert.match(
    shown.output.stdout.join(""),
    /\tlabels lane=import,owner=alice\t/u,
  );
  assert.match(shown.output.stdout.join(""), /\ttitle Import lead\t/u);
  assert.doesNotMatch(unset.output.stdout.join(""), /\t(role|labels|title) /u);
});

void test("session import --confirm-stdin confirms the piped previews and reads no file", async () => {
  const file = await manifestFile([
    { harness: "claude-code", nativeId, workspaceId: "workspace_01" },
  ]);
  const previewed = await run([
    "--json",
    "session",
    "import",
    "--from",
    file,
    "--dry-run",
  ]);
  const artifact = previewed.output.stdout.join("");
  const { commandId } = (
    JSON.parse(artifact) as {
      result: { result: { entries: { commandId: string }[] } };
    }
  ).result.result.entries[0] ?? { commandId: "" };
  const { calls, code, output } = await run(
    ["--json", "session", "import", "--confirm-stdin"],
    artifact,
    { confirm: { ...adopted, commandId } },
  );
  assert.equal(code, 0);
  assert.deepEqual(calls.confirmSessionAdopt, [
    { inputDigest: digest, previewId: adoptPreviewId },
  ]);
  assert.equal(calls.previewSessionAdopt, undefined);
  const entries = (
    JSON.parse(output.stdout.join("")) as {
      result: { result: { entries: { outcome: string; sessionId: string }[] } };
    }
  ).result.result.entries;
  assert.deepEqual(
    entries.map((e) => [e.outcome, e.sessionId]),
    [["adopted", "session_01"]],
  );
});

type Envelope = {
  error?: { code: string };
  ok: boolean;
  result: { result: { entries: { outcome: string }[] } };
};

const previewArtifact = async (preview?: unknown, count = 1) => {
  const file = await manifestFile(
    Array.from({ length: count }, (_, index) => ({
      harness: "claude-code",
      nativeId: `${nativeId}-${String(index)}`,
      workspaceId: "workspace_01",
    })),
  );
  const { output } = await run(
    ["--json", "session", "import", "--from", file, "--dry-run"],
    undefined,
    { preview },
  );
  const artifact = output.stdout.join("");
  const { commandId } = (
    JSON.parse(artifact) as {
      result: { result: { entries: { commandId: string }[] } };
    }
  ).result.result.entries[0] ?? { commandId: "" };
  return { artifact, commandId };
};

void test("session import --confirm-stdin reports a refused entry as ok:false with its error", async () => {
  const { artifact } = await previewArtifact();
  const { code, output } = await run(
    ["--json", "session", "import", "--confirm-stdin"],
    artifact,
    {
      failure: {
        code: "storage_conflict",
        message: "The preview expired; preview again.",
        retryable: false,
      },
    },
  );
  const envelope = JSON.parse(output.stdout.join("")) as Envelope;
  assert.equal(code, 1);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error?.code, "adoption_refused");
  assert.deepEqual(
    envelope.result.result.entries.map((entry) => entry.outcome),
    ["refused"],
  );
});

void test("session import --confirm-stdin reports a lost acknowledgement as ok:false", async () => {
  const { artifact } = await previewArtifact();
  const { code, output } = await run(
    ["--json", "session", "import", "--confirm-stdin"],
    artifact,
    {
      failure: {
        code: "outcome_unknown",
        message: "No answer arrived.",
        retryable: false,
      },
    },
  );
  const envelope = JSON.parse(output.stdout.join("")) as Envelope;
  assert.equal(code, 1);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error?.code, "outcome_unknown");
  assert.deepEqual(
    envelope.result.result.entries.map((entry) => entry.outcome),
    ["unknown"],
  );
});

void test("a preview printed near the stdin limit is read whole by --confirm-stdin", async () => {
  const count = 16;
  const bare = await previewArtifact(undefined, count);
  const room = 65_536 - new TextEncoder().encode(bare.artifact).length;
  const preview = {
    ...adoptPreview,
    workingDirectory: "x".repeat(
      adoptPreview.workingDirectory.length + Math.floor(room / count),
    ),
  };
  const { artifact } = await previewArtifact(preview, count);
  const bytes = new TextEncoder().encode(artifact).length;
  assert.ok(bytes <= 65_536 && bytes > 65_536 - count, String(bytes));
  // Trailing blanks keep the JSON valid and set the size to each boundary
  // byte; the real bounded reader decides which side fails.
  const exact = `${artifact}${" ".repeat(65_536 - bytes)}`;
  assert.equal(new TextEncoder().encode(exact).length, 65_536);
  const { output } = await run(
    ["--json", "session", "import", "--confirm-stdin"],
    exact,
  );
  const envelope = JSON.parse(output.stdout.join("")) as Envelope;
  assert.equal(envelope.result.result.entries.length, count);
  const over = await run(
    ["--json", "session", "import", "--confirm-stdin"],
    `${exact} `,
  );
  assert.equal(over.code, 64);
  assert.deepEqual(over.calls, {});
  assert.match(over.output.stderr.join(""), /exceeds the bounded/u);
});

[
  ["session", "import", "--dry-run"],
  ["session", "import", "--from", "sessions.json", "--confirm-stdin"],
  ["session", "import", "--from", "/nonexistent/sessions.json", "--dry-run"],
].forEach((arguments_) => {
  void test(`rejects '${arguments_.join(" ")}' before transport`, async () => {
    const { calls, code } = await run(["--json", ...arguments_]);
    assert.equal(code, 64);
    assert.deepEqual(calls, {});
  });
});

void test("session import --confirm-stdin rejects a piped preview that is not an import", async () => {
  const { calls, code } = await run(
    ["--json", "session", "import", "--confirm-stdin"],
    JSON.stringify(adoptPreview),
  );
  assert.equal(code, 64);
  assert.deepEqual(calls, {});
});
