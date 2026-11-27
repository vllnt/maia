import { describe, expect, it } from "vitest";

import {
  sessionArchiveParametersSchema,
  sessionArchiveResultSchema,
  sessionBaseRefSchema,
  sessionCreateParametersSchema,
  sessionDiffParametersSchema,
  sessionDiffResultSchema,
  sessionEventSchema,
  sessionGitStatusParametersSchema,
  sessionGitStatusResultSchema,
  sessionSchema,
} from "./contract.js";

const base = "a".repeat(40);
const branchTip = "b".repeat(40);
const at = "2026-10-02T12:00:00.000Z";

const session = {
  createdAt: at,
  executor: { connectionId: "connection_codex", kind: "codex-cli" },
  id: "session_coder",
  projectId: "project_app",
  revision: "4",
  schemaVersion: 4,
  state: "stopped",
  updatedAt: at,
  workspaceId: "workspace_coder",
  workspaceRevision: "2",
  worktree: {
    baseRef: "main",
    baseRevision: base,
    branch: "maia/workspace_coder",
    setup: "succeeded",
    state: "archived",
  },
} as const;

const withSkills = (skills: unknown) =>
  sessionSchema.safeParse({
    ...session,
    worktree: { ...session.worktree, skills },
  }).success;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "4",
  commandId: "command_archive",
  createdAt: at,
  eventCursor: "12",
  method: "session.archive",
  receiptId: "receipt_archive",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_coder", type: "session" },
  updatedAt: at,
} as const;

const archiveResult = {
  archive: {
    branch: "maia/workspace_coder",
    branchRevision: branchTip,
    pruneAfter: "2026-10-02T13:00:00.000Z",
    snapshot: "committed",
  },
  delivery: "new",
  method: "session.archive",
  receipt,
  session,
} as const;

const diffResult = {
  baseRevision: base,
  branch: "maia/workspace_coder",
  deletions: 1,
  files: [
    { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
    { path: "assets/logo.png", status: "added" },
    {
      deletions: 0,
      insertions: 0,
      path: "docs/new.md",
      previousPath: "docs/old.md",
      status: "renamed",
    },
  ],
  insertions: 3,
  method: "session.diff",
  patch: "diff --git a/src/app.ts b/src/app.ts\n",
  sessionId: "session_coder",
  totalFiles: 3,
} as const;

const statOnlyWithMark = () => {
  const { patch: _patch, ...statOnly } = diffResult;
  return { ...statOnly, patchTruncated: true };
};

const sessionEvent = (eventType: string, payload: unknown) => ({
  commandId: "command_archive",
  eventType,
  globalCursor: "12",
  payload,
  recordedAt: at,
  schemaVersion: 4,
  sessionCursor: "5",
  sessionId: "session_coder",
});

const accepted = (
  schema: { readonly safeParse: (value: unknown) => { success: boolean } },
  values: readonly unknown[],
) => values.map((value) => schema.safeParse(value).success);

describe("coding Session worktree protocol", () => {
  it("accepts branch, tag, remote and commit base refs", () => {
    const names = [
      "main",
      "origin/main",
      "release/1.2.0",
      "v1.0.0",
      base,
      "feature/a_b+c@1",
    ];
    expect(accepted(sessionBaseRefSchema, names)).toEqual(
      names.map(() => true),
    );
  });

  it("rejects option-like, range, suffix, traversal and hidden base refs", () => {
    const names = [
      "",
      "-main",
      "--upload-pack=evil",
      "main..evil",
      "../main",
      "main/../../x",
      "HEAD~1",
      "main^",
      "main@{1}",
      "a b",
      "a:b",
      "refs//heads",
      "feature/.hidden",
      ".hidden",
      "main/",
      "main.",
      "main.lock",
      "x".repeat(256),
      "a\0b",
      "a\nb",
    ];
    expect(accepted(sessionBaseRefSchema, names)).toEqual(
      names.map(() => false),
    );
  });

  it("creates a coding Session only for a vendor executor", () => {
    const create = {
      commandId: "command_create",
      expectedRevision: "0",
      workspaceId: "workspace_main",
      worktree: { baseRef: "main" },
    };
    expect(
      accepted(sessionCreateParametersSchema, [
        { ...create, executor: "codex-cli" },
        { ...create, connectionId: "connection_claude" },
        create,
        {
          ...create,
          definitionRef: {
            contentDigest: `sha256:${"c".repeat(64)}`,
            key: "coder",
            version: "1",
          },
        },
        { ...create, executor: "codex-cli", worktree: {} },
        {
          ...create,
          executor: "codex-cli",
          worktree: { baseRef: "main", path: "/tmp/elsewhere" },
        },
      ]),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("projects a worktree only on an executor Session", () => {
    const { executor: _executor, ...withoutExecutor } = session;
    expect(accepted(sessionSchema, [session, withoutExecutor])).toEqual([
      true,
      false,
    ]);
    expect(
      sessionSchema.safeParse({
        ...session,
        worktree: { ...session.worktree, state: "deleted" },
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({
        ...session,
        worktree: { ...session.worktree, branch: "main" },
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({
        ...session,
        worktree: { ...session.worktree, setup: "skipped" },
      }).success,
    ).toBe(false);
  });

  it("lists injected Skills by name and SKILL.md digest", () => {
    expect(withSkills([])).toBe(true);
    expect(withSkills([{ digest: "c".repeat(64), name: "maia-worker" }])).toBe(
      true,
    );
    expect(withSkills([{ digest: "c".repeat(63), name: "maia-worker" }])).toBe(
      false,
    );
    expect(withSkills([{ digest: "c".repeat(64), name: "../worker" }])).toBe(
      false,
    );
    expect(
      withSkills(
        Array.from({ length: 9 }, () => ({
          digest: "c".repeat(64),
          name: "maia-worker",
        })),
      ),
    ).toBe(false);
  });

  it("bounds the diff to a file list, totals and a truncated patch", () => {
    expect(
      accepted(sessionDiffParametersSchema, [
        { sessionId: "session_coder" },
        { sessionId: "session_coder", stat: true },
        { sessionId: "session_coder", stat: "yes" },
        { path: "/etc", sessionId: "session_coder" },
        {},
      ]),
    ).toEqual([true, true, false, false, false]);
    const { patch: _patch, ...statOnly } = diffResult;
    expect(
      accepted(sessionDiffResultSchema, [
        diffResult,
        statOnly,
        { ...diffResult, patchTruncated: true },
      ]),
    ).toEqual([true, true, true]);
  });

  it("rejects malformed diff files, totals and oversized patches", () => {
    const withFile = (file: Record<string, unknown>) => ({
      ...diffResult,
      files: [file],
      totalFiles: 1,
    });
    const invalid = [
      withFile({ insertions: 1, path: "a", status: "modified" }),
      withFile({ path: "a", previousPath: "b", status: "modified" }),
      withFile({ path: "a", status: "renamed" }),
      withFile({ path: "", status: "added" }),
      withFile({ path: "a\0b", status: "added" }),
      withFile({ deletions: -1, insertions: 0, path: "a", status: "added" }),
      withFile({ path: "a", status: "unmerged" }),
      { ...diffResult, totalFiles: 2 },
      { ...statOnlyWithMark() },
      { ...diffResult, patch: "x".repeat(48 * 1024 + 1) },
      {
        ...diffResult,
        files: Array.from({ length: 257 }, (_, index) => ({
          path: `f${String(index)}`,
          status: "added",
        })),
        totalFiles: 257,
      },
      { ...diffResult, method: "session.show" },
    ];
    expect(accepted(sessionDiffResultSchema, invalid)).toEqual(
      invalid.map(() => false),
    );
  });

  it("archives with compare-and-set input and an exact receipt", () => {
    expect(
      accepted(sessionArchiveParametersSchema, [
        {
          commandId: "command_archive",
          expectedRevision: "4",
          sessionId: "session_coder",
        },
        { commandId: "command_archive", sessionId: "session_coder" },
        {
          commandId: "command_archive",
          expectedRevision: "4",
          force: true,
          sessionId: "session_coder",
        },
      ]),
    ).toEqual([true, false, false]);
    expect(sessionArchiveResultSchema.safeParse(archiveResult).success).toBe(
      true,
    );
  });

  it("retires a Session without a worktree, stopped and with no archive", () => {
    const { worktree: _worktree, ...bare } = session;
    const retired = {
      delivery: "new",
      method: "session.archive",
      receipt,
      session: bare,
    };
    expect(
      accepted(sessionArchiveResultSchema, [
        retired,
        { ...retired, session: { ...bare, state: "running" } },
        { ...retired, archive: archiveResult.archive },
        { ...archiveResult, archive: undefined },
      ]),
    ).toEqual([true, false, false, false]);
  });

  it("rejects an archive result that does not match its Session or receipt", () => {
    const invalid = [
      { ...archiveResult, receipt: { ...receipt, method: "session.stop" } },
      {
        ...archiveResult,
        receipt: {
          ...receipt,
          target: { id: "session_other", type: "session" },
        },
      },
      {
        ...archiveResult,
        session: {
          ...session,
          worktree: { ...session.worktree, state: "active" },
        },
      },
      {
        ...archiveResult,
        archive: { ...archiveResult.archive, branch: "maia/workspace_other" },
      },
      {
        ...archiveResult,
        archive: { ...archiveResult.archive, snapshot: "discarded" },
      },
    ];
    expect(accepted(sessionArchiveResultSchema, invalid)).toEqual(
      invalid.map(() => false),
    );
  });

  it("journals archive and worktree removal as Session events", () => {
    expect(
      accepted(sessionEventSchema, [
        sessionEvent("session.archived", archiveResult.archive),
        sessionEvent("session.worktree.removed", {
          branch: "maia/workspace_coder",
          cleanupOperationId: "operation_remove",
        }),
        sessionEvent("session.worktree.removed", {
          branch: "maia/workspace_coder",
        }),
        sessionEvent("session.worktree.removed", {
          branch: "main",
          cleanupOperationId: "operation_remove",
        }),
      ]),
    ).toEqual([true, true, false, false]);
  });
});

describe("session.git.status", () => {
  const gitStatus = {
    ahead: 2,
    baseRef: "main",
    baseRevision: base,
    behind: 1,
    branch: "maia/workspace_coder",
    changedFiles: 3,
    dirty: true,
    headRevision: branchTip,
    method: "session.git.status",
    observedAt: at,
    sessionId: "session_coder",
    upstream: { ahead: 0, behind: 4, name: "origin/maia/workspace_coder" },
  } as const;
  const {
    ahead: _ahead,
    baseRevision: _baseRevision,
    behind: _behind,
    ...unreadableBase
  } = gitStatus;

  it("takes the Session alone", () => {
    expect(
      accepted(sessionGitStatusParametersSchema, [
        { sessionId: "session_coder" },
        { fetch: true, sessionId: "session_coder" },
        {},
      ]),
    ).toEqual([true, false, false]);
  });

  it("leaves an unreadable count absent and ties dirty to the changed files", () => {
    expect(
      accepted(sessionGitStatusResultSchema, [
        gitStatus,
        { ...gitStatus, changedFiles: 0, dirty: false, upstream: undefined },
        unreadableBase,
        { ...gitStatus, branch: undefined },
        { ...gitStatus, upstream: { name: "origin/main" } },
        { ...unreadableBase, ahead: 0 },
        { ...gitStatus, behind: undefined },
        { ...gitStatus, baseRevision: undefined },
        { ...gitStatus, dirty: false },
        { ...gitStatus, changedFiles: 0 },
        { ...gitStatus, ahead: -1 },
        { ...gitStatus, upstream: { ahead: 1, name: "origin/main" } },
        { ...gitStatus, headRevision: "HEAD" },
        { ...gitStatus, extra: true },
      ]),
    ).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
