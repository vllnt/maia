import assert from "node:assert/strict";
import test from "node:test";

import { formatSessionResult, formatSessionShow } from "./human.js";
import { activityLabel } from "./tasks.js";

const page = {
  headSessionCursor: "5",
  items: [],
  method: "session.events.list",
  sessionId: "session_01",
} as const;

void test("leads the human session events with where pruned history now starts", () => {
  assert.equal(
    formatSessionResult({
      command: "session.events.list",
      result: { ...page, oldestRetainedCursor: "3" },
    }),
    "Earlier history was pruned.\nNo events.\n",
  );
  assert.equal(
    formatSessionResult({ command: "session.events.list", result: page }),
    "No events.\n",
  );
});

void test("labels an idle Session whose latest turn completed as done, and nothing else", () => {
  assert.deepEqual(
    [
      { activity: "idle", latestTurnState: "completed" },
      { activity: "idle", latestTurnState: "failed" },
      { activity: "idle", latestTurnState: "completed", status: "done" },
      { activity: "idle", latestTurnState: "completed", status: "error" },
      { activity: "idle" },
      { activity: "working", latestTurnState: "completed" },
      { activity: "waiting_approval" },
      {},
    ].map((session) => activityLabel(session as never)),
    [
      "done",
      "idle",
      "done",
      "idle",
      "idle",
      "working",
      "waiting_approval",
      "-",
    ],
  );
});

void test("shows the activity and the latest turn state only when the Node reports them", () => {
  const session = {
    createdAt: "2026-11-03T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "3",
    schemaVersion: "maia.session.v1",
    state: "running",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const text = (extra: object) =>
    formatSessionShow({ session: { ...session, ...extra } as never });
  assert.match(
    text({ activity: "idle", latestTurnState: "completed" }),
    /activity:\s+done\nlatest-turn:\s+completed\n/u,
  );
  assert.match(
    text({ activity: "idle", latestTurnState: "completed", status: "error" }),
    /activity:\s+idle\nlatest-turn:\s+completed\n/u,
  );
  assert.doesNotMatch(text({}), /activity|latest-turn/u);
});

void test("shows why a recovering Session stopped retrying in the human session show", () => {
  const session = {
    id: "session_01",
    projectId: "project_01",
    revision: "3",
    schemaVersion: "maia.session.v1",
    state: "recovering",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const show = (extra: object) =>
    formatSessionShow({ session: { ...session, ...extra } as never });
  assert.match(
    show({
      recovery: {
        code: "recovery_exhausted",
        message:
          "Resuming stopped after 4 tries. Run: maia session resume session_01",
      },
    }),
    /recovering: recovery_exhausted: Resuming stopped after 4 tries\. Run: maia session resume session_01\n$/u,
  );
  assert.doesNotMatch(show({}), /recovery_exhausted|recovering:/u);
});

void test("shows a Session's labels and last change in the human session show", () => {
  const session = {
    id: "session_01",
    revision: "3",
    state: "idle",
    updatedAt: "2026-08-10T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const text = formatSessionShow({
    session: { ...session, labels: { lane: "e1", owner: "ci-bot" } },
  } as never);
  assert.match(text, /labels: +lane=e1,owner=ci-bot\n/u);
  assert.match(text, /updated: +2026-08-10T08:00:00\.000Z\n/u);
  assert.doesNotMatch(formatSessionShow({ session } as never), /labels/u);
});

void test("shows the status, and the prompt with its options while the Session waits on one", () => {
  const session = {
    createdAt: "2026-11-03T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "3",
    schemaVersion: "maia.session.v1",
    state: "running",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const text = formatSessionShow({
    session: {
      ...session,
      prompt: {
        approvalId: "approval_01",
        expiresAt: "2026-11-03T08:10:00.000Z",
        kind: "question",
        options: [
          { label: "Postgres", optionId: "option_1" },
          { label: "SQLite", optionId: "option_2" },
        ],
        summary: "Database\nWhich one?",
      },
      status: "question",
    } as never,
  });
  assert.match(text, /status:\s+question\n/u);
  assert.match(
    text,
    /prompt: approval_01\tquestion\texpires=2026-11-03T08:10:00.000Z\n {4}Database\n {4}Which one\?\n {2}option_1\tPostgres\n {2}option_2\tSQLite\n/u,
  );
  assert.doesNotMatch(
    formatSessionShow({ session: session as never }),
    /status|prompt/u,
  );
});

void test("names a sandboxed executor Session without a worktree read-only in create and show", () => {
  const session = {
    executor: { kind: "codex-cli" },
    id: "session_01",
    revision: "3",
    state: "idle",
    updatedAt: "2026-08-10T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const show = (extra: object) =>
    formatSessionShow({ session: { ...session, ...extra } } as never);
  const create = (extra: object) =>
    formatSessionResult({
      command: "session.create",
      result: {
        executor: session.executor,
        revision: "1",
        sessionId: "session_01",
        state: "created",
        workspaceId: "workspace_01",
        workspaceRevision: "1",
        ...extra,
      },
    } as never);
  const readOnly =
    /access: +read-only \(no worktree: create with --base to write\)\n/u;
  assert.match(show({}), readOnly);
  assert.match(create({}), readOnly);
  const worktree = { worktree: { baseRef: "HEAD", branch: "maia/w1" } };
  assert.match(show(worktree), /access: +write \(own worktree\)\n/u);
  assert.match(create(worktree), /access: +write \(own worktree\)\n/u);
  assert.doesNotMatch(show({ containment: "none" }), /access/u);
  assert.doesNotMatch(show({ executor: undefined }), /access/u);
});

void test("marks a child on another Node whose Node the parent's Node cannot read", () => {
  const session = {
    id: "session_parent",
    projectId: "project_01",
    revision: "3",
    schemaVersion: "maia.session.v1",
    state: "running",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const child = {
    linkedAt: "2026-11-03T08:00:00.000Z",
    node: "laptop",
    observedState: "running",
    sessionId: "session_child",
    state: "linked",
  } as const;
  const show = (extra: object) =>
    formatSessionShow({
      remoteChildren: [{ ...child, ...extra }],
      session: session as never,
    });
  assert.match(
    show({ unreachable: true }),
    /^child\tlaptop\tsession_child\trunning\tno parent wake: this Node cannot read Node laptop$/mu,
  );
  assert.match(show({}), /^child\tlaptop\tsession_child\trunning$/mu);
});

void test("names the Session's Project, harness, model and effort in the human session show, and no line it lacks", () => {
  const session = {
    id: "session_01",
    projectId: "project_01",
    revision: "3",
    schemaVersion: "maia.session.v1",
    state: "idle",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const show = (extra: object) =>
    formatSessionShow({ session: { ...session, ...extra } as never });
  const text = show({
    executor: {
      connectionId: "connection_01",
      effort: "high",
      kind: "codex-cli",
      model: "model-large",
    },
  });
  assert.match(text, /project:\s+project_01\n/u);
  assert.match(
    text,
    /harness:\s+codex-cli\nmodel:\s+model-large\neffort:\s+high\n/u,
  );
  assert.doesNotMatch(show({}), /harness|model|effort/u);
});

void test("names the tool groups and MCP servers a Session started with in the human session show, and no line it lacks", () => {
  const session = {
    createdAt: "2026-11-03T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "3",
    schemaVersion: 4,
    state: "idle",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  } as const;
  const show = (
    extra: Pick<
      Parameters<typeof formatSessionShow>[0]["session"],
      "mcpServers" | "tools"
    >,
  ) => formatSessionShow({ session: { ...session, ...extra } });
  assert.match(
    show({ mcpServers: ["echo", "docs"], tools: ["board", "mailbox"] }),
    /tools:\s+board,mailbox\nmcp:\s+echo,docs\n/u,
  );
  assert.match(
    show({ mcpServers: [], tools: [] }),
    /tools:\s+core only\nmcp:\s+none\n/u,
  );
  assert.doesNotMatch(show({}), /tools:|mcp:/u);
});

void test("prints a one-line context breakdown when present and omits it when absent", () => {
  const session = {
    createdAt: "2026-11-03T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "3",
    schemaVersion: 4,
    state: "running",
    updatedAt: "2026-11-03T08:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  } as const;
  const reported = formatSessionShow({
    contextBreakdown: {
      basis: "reported",
      compacted: true,
      segments: [
        { basis: "estimated", kind: "system", percent: 6, tokens: 60_000 },
        { basis: "estimated", kind: "tools", percent: 11, tokens: 110_000 },
        { basis: "estimated", kind: "messages", percent: 18, tokens: 180_000 },
        {
          basis: "estimated",
          kind: "tool_outputs",
          percent: 6,
          tokens: 60_000,
        },
      ],
      totalTokens: 410_000,
      windowTokens: 1_000_000,
    },
    session,
  });
  assert.match(
    reported,
    /context:\s+410k \/ 1m \(41%\) \(system 6%, tools 11%, messages 18%, tool outputs 6%, compacted\)\n/u,
  );
  const estimated = formatSessionShow({
    contextBreakdown: {
      basis: "estimated",
      segments: [
        { basis: "estimated", kind: "messages", percent: 100, tokens: 14_000 },
      ],
      totalTokens: 14_000,
    },
    session,
  });
  assert.match(estimated, /context:\s+~14k est\. \(messages 14k\)\n/u);
  assert.doesNotMatch(formatSessionShow({ session }), /context:/u);
});
