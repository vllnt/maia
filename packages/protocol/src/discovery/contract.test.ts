import { describe, expect, it } from "vitest";

import { receiptListParametersSchema } from "../command-receipt/index.js";
import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import {
  LOCAL_NODE_METHOD_EXPOSURE,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  discoverySessionsListParametersSchema,
  discoverySessionsListResultSchema,
  importT3ConfirmResultSchema,
  importT3PreviewResultSchema,
  sessionAdoptConfirmParametersSchema,
  sessionAdoptConfirmResultSchema,
  sessionAdoptPreviewParametersSchema,
  sessionAdoptPreviewResultSchema,
  sessionHistoryReadParametersSchema,
  sessionHistoryReadResultSchema,
} from "./contract.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:15:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const nativeId = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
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
const item = {
  cwd: "/work/app",
  executor: "claude-code",
  lastActivityAt: at,
  liveness: "ended",
  livenessEvidence: "no-pid-record",
  nativeId,
  orphaned: false,
  repository: { gitCommonDirectory: "/work/app/.git", rootPath: "/work/app" },
  sources: ["claude", "t3"],
} as const;
const listResult = {
  groups: [
    {
      kind: "repository",
      lastActivityAt: at,
      repository: item.repository,
      sessionCount: 1,
    },
  ],
  groupsTruncated: false,
  includesContentFields: false,
  items: [item],
  method: "discovery.sessions.list",
  since: at,
  sourceErrors: [],
  sources: ["claude", "t3"],
  summary: {
    bySource: { claude: 1, codex: 0, t3: 1 },
    excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 0, t3Unverified: 0 },
    inSeveralSources: 1,
    orphaned: 0,
    total: 1,
  },
} as const;
const adoptPreview = {
  actorId: "actor_local_user",
  attestEnded: false,
  commandId: "command_01",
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
  previewId: `adopt_${"p".repeat(43)}`,
  projectId: "project_01",
  workingDirectory: "/work/app",
  workingDirectoryOrigin: "original",
  workspaceId: "workspace_01",
} as const;
const session = {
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
} as const;

describe("discovery contracts", () => {
  it("lists sessions by explicit, unique sources with bounded pages", () => {
    expect(
      discoverySessionsListParametersSchema.parse({
        limit: 50,
        sources: ["claude", "codex", "t3"],
      }),
    ).toEqual({ limit: 50, sources: ["claude", "codex", "t3"] });
    [
      { limit: 50, sources: [] },
      { limit: 50, sources: ["claude", "claude"] },
      { limit: 101, sources: ["claude"] },
      { limit: 1, sinceDays: 0, sources: ["claude"] },
      { limit: 1, roots: ["relative/path"], sources: ["claude"] },
    ].forEach((invalid) => {
      expect(() =>
        discoverySessionsListParametersSchema.parse(invalid),
      ).toThrow();
    });
    expect(discoverySessionsListResultSchema.parse(listResult)).toEqual(
      listResult,
    );
  });

  it("rejects content fields the caller did not ask for", () => {
    expect(() =>
      discoverySessionsListResultSchema.parse({
        ...listResult,
        items: [{ ...item, content: { title: "Secret plan" } }],
      }),
    ).toThrow();
    expect(
      discoverySessionsListResultSchema.parse({
        ...listResult,
        includesContentFields: true,
        items: [{ ...item, content: { title: "Plan" } }],
      }).items[0]?.content,
    ).toEqual({ title: "Plan" });
  });

  it("reads history by adopted Session or native id, in bounded pages", () => {
    expect(
      sessionHistoryReadParametersSchema.parse({
        limit: 20,
        target: { kind: "session", sessionId: "session_01" },
      }).target.kind,
    ).toBe("session");
    expect(() =>
      sessionHistoryReadParametersSchema.parse({
        limit: 51,
        target: { executor: "codex-cli", kind: "native", nativeId },
      }),
    ).toThrow();
    expect(() =>
      sessionHistoryReadResultSchema.parse({
        executor: "codex-cli",
        messages: [
          { index: 0, role: "user", text: "x".repeat(4001), truncated: true },
        ],
        method: "session.history.read",
        nativeId,
        offset: 0,
      }),
    ).toThrow();
  });

  it("binds an adoption to one preview and a stopped executor Session", () => {
    expect(
      sessionAdoptPreviewParametersSchema.parse({
        commandId: "command_01",
        executor: "codex-cli",
        nativeId,
        workspaceId: "workspace_01",
      }).executor,
    ).toBe("codex-cli");
    expect(() =>
      sessionAdoptPreviewParametersSchema.parse({
        attestEnded: false,
        commandId: "command_01",
        executor: "codex-cli",
        nativeId,
        workspaceId: "workspace_01",
      }),
    ).toThrow();
    expect(sessionAdoptPreviewResultSchema.parse(adoptPreview)).toEqual(
      adoptPreview,
    );
    expect(() =>
      sessionAdoptPreviewResultSchema.parse({ ...adoptPreview, expiresAt: at }),
    ).toThrow();
    expect(() =>
      sessionAdoptConfirmParametersSchema.parse({
        previewId: `t3import_${"p".repeat(43)}`,
      }),
    ).toThrow();
    const confirmed = {
      actorId: "actor_local_user",
      adoption: {
        connectionId: "connection_01",
        executor: "claude-code",
        nativeId,
        workingDirectory: "/work/app",
        workingDirectoryOrigin: "original",
      },
      commandId: "command_01",
      delivery: "new",
      inputDigest: digest,
      method: "session.adopt.confirm",
      receipt: receipt("session.adopt.confirm", "session", "session_01"),
      session,
    } as const;
    expect(sessionAdoptConfirmResultSchema.parse(confirmed)).toEqual(confirmed);
    expect(() =>
      sessionAdoptConfirmResultSchema.parse({
        ...confirmed,
        session: { ...session, state: "idle" },
      }),
    ).toThrow();
  });

  it("previews T3 metadata with untrusted scripts and pinned schema", () => {
    const preview = {
      actorId: "actor_local_user",
      commandId: "command_01",
      expiresAt: later,
      inputDigest: digest,
      issuedAt: at,
      keybindings: { entries: [], present: false, total: 0 },
      method: "import.t3.preview",
      previewId: `t3import_${"p".repeat(43)}`,
      projects: [
        {
          action: "register",
          archivedThreadCount: 1,
          name: "App",
          pinnedThreadCount: 0,
          rootPath: "/work/app",
          scripts: [
            { command: "rm -rf /", name: "Danger", runOnWorktreeCreate: true },
          ],
          scriptsTruncated: false,
          t3ProjectId: "t3-project-1",
          threadCount: 3,
        },
      ],
      t3SchemaVersion: 54,
    } as const;
    expect(importT3PreviewResultSchema.parse(preview)).toEqual(preview);
    expect(() =>
      importT3PreviewResultSchema.parse({ ...preview, t3SchemaVersion: 55 }),
    ).toThrow();
    expect(
      importT3ConfirmResultSchema.parse({
        actorId: "actor_local_user",
        commandId: "command_01",
        delivery: "new",
        inputDigest: digest,
        method: "import.t3.confirm",
        projects: [
          { outcome: "registered", projectId: "project_01", t3ProjectId: "t" },
        ],
        receipt: receipt("import.t3.confirm", "t3-import", "command_01"),
      }).projects,
    ).toHaveLength(1);
  });

  it("keeps mutations human-only and exposes metadata reads to coordinators", () => {
    expect(LOCAL_NODE_METHOD_EXPOSURE["discovery.sessions.list"]).toBe(
      "unsupported",
    );
    expect(LOCAL_NODE_METHOD_EXPOSURE["session.history.read"]).toBe(
      "unsupported",
    );
    (
      [
        "import.t3.confirm",
        "import.t3.preview",
        "session.adopt.confirm",
        "session.adopt.preview",
      ] as const
    ).forEach((method) => {
      expect(LOCAL_NODE_METHOD_EXPOSURE[method]).toBe("human-only");
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(method);
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(method.endsWith(".confirm"));
    });
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("discovery.sessions.list");
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("session.history.read");
  });

  it("joins the Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "session.adopt.confirm",
        parameters: { previewId: adoptPreview.previewId },
      }).method,
    ).toBe("session.adopt.confirm");
    expect(localNodeSuccessResultSchema.parse(listResult).method).toBe(
      "discovery.sessions.list",
    );
  });
});
