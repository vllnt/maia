import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { findEventKind } from "../event/index.js";
import { agentExposureOf } from "../feature/index.js";
import { receiptListParametersSchema } from "../local-node/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  ALREADY_ADOPTED_ERROR_CODE,
  discoverySessionsListParametersSchema,
  discoverySessionsListResultSchema,
  SESSION_DETACHED_ERROR_CODE,
  SESSION_READ_ONLY_ERROR_CODE,
  sessionAdoptAlreadyAdoptedSchema,
  sessionAdoptConfirmParametersSchema,
  sessionAdoptConfirmResultSchema,
  sessionAdoptPreviewParametersSchema,
  sessionAdoptPreviewResultSchema,
  sessionAttachmentChangedSchema,
  sessionDetachConfirmParametersSchema,
  sessionDetachConfirmResultSchema,
  sessionDetachPreviewParametersSchema,
  sessionDetachPreviewResultSchema,
  sessionHistoryReadParametersSchema,
  sessionHistoryReadResultSchema,
  sessionHistorySearchParametersSchema,
  sessionHistorySearchResultSchema,
  sessionWriterSchema,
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
  sources: ["claude"],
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
  sources: ["claude"],
  summary: {
    bySource: { claude: 1, codex: 0 },
    excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 0 },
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

/** A history page whose one message names `turnId`. */
const historyPage = (turnId: unknown) => ({
  executor: "codex-cli",
  messages: [{ index: 0, role: "user", text: "hi", truncated: false, turnId }],
  method: "session.history.read",
  nativeId,
  offset: 0,
});

/** A history page whose one message is `message`. */
const pageOf = (message: Readonly<Record<string, unknown>>) => ({
  ...historyPage("turn_01"),
  messages: [{ index: 0, truncated: false, ...message }],
});

describe("discovery contracts", () => {
  it("lists sessions by explicit, unique sources with bounded pages", () => {
    expect(
      discoverySessionsListParametersSchema.parse({
        limit: 50,
        sources: ["claude", "codex"],
      }),
    ).toEqual({ limit: 50, sources: ["claude", "codex"] });
    [
      { limit: 50, sources: [] },
      { limit: 50, sources: ["other"] },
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

  it("filters by adoption and by running, with fixed words", () => {
    const base = { limit: 10, sources: ["claude"] };
    [
      { adopted: "only", observed: "running" },
      { adopted: "none" },
      { observed: "running" },
      {},
    ].forEach((filters) => {
      expect(
        discoverySessionsListParametersSchema.parse({ ...base, ...filters }),
      ).toEqual({ ...base, ...filters });
    });
    [
      { adopted: "all" },
      { adopted: true },
      { liveness: "live" },
      { observed: "live" },
      { observed: "unknown" },
      { observed: ["running"] },
    ].forEach((invalid) => {
      expect(() =>
        discoverySessionsListParametersSchema.parse({ ...base, ...invalid }),
      ).toThrow();
    });
  });

  it("names the stores a listing stopped short of, each at most once", () => {
    ["claude", "codex"].forEach((source) => {
      expect(
        discoverySessionsListResultSchema.parse({
          ...listResult,
          truncatedSources: [source],
        }).truncatedSources,
      ).toEqual([source]);
    });
    expect(
      discoverySessionsListResultSchema.parse({
        ...listResult,
        truncatedSources: [],
      }).truncatedSources,
    ).toEqual([]);
    [["other"], ["claude", "claude"], "claude"].forEach((invalid) => {
      expect(() =>
        discoverySessionsListResultSchema.parse({
          ...listResult,
          truncatedSources: invalid,
        }),
      ).toThrow();
    });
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

  it("validates a bounded literal search and its occurrence page", () => {
    const parameters = {
      limit: 2,
      offset: 10,
      query: "a+b",
      sessionId: "session_01",
    };
    const method = "session.history.search";
    expect(
      localNodeRequestPayloadSchema.parse({ method, parameters }),
    ).toMatchObject({ method, parameters });
    [
      { limit: 51 },
      { offset: -1 },
      { query: "" },
      { query: " x" },
      { query: "a\nb" },
      { query: "x".repeat(257) },
    ].forEach((invalid) => {
      expect(() =>
        sessionHistorySearchParametersSchema.parse({
          ...parameters,
          ...invalid,
        }),
      ).toThrow();
    });

    const occurrence = {
      after: ".",
      before: "",
      match: "a+b",
      messageIndex: 92,
      start: 0,
    };
    const page = {
      matches: [occurrence],
      method,
      offset: 10,
      sessionId: "session_01",
      total: 11,
    };
    expect(sessionHistorySearchResultSchema.parse(page)).toEqual(page);
    expect(() =>
      sessionHistorySearchResultSchema.parse({ ...page, total: 10 }),
    ).toThrow();
    expect(() =>
      sessionHistorySearchResultSchema.parse({
        ...page,
        matches: [{ ...occurrence, start: 4000 }],
      }),
    ).toThrow();
  });

  it("names the Maia turn of a history message when the Node can, and only by its ID", () => {
    expect(
      sessionHistoryReadResultSchema.parse(historyPage("turn_01")).messages[0]
        ?.turnId,
    ).toBe("turn_01");
    expect(() =>
      sessionHistoryReadResultSchema.parse(historyPage("")),
    ).toThrow();
  });

  it("names how one tool call ended on a tool message alone", () => {
    expect(
      sessionHistoryReadResultSchema.parse(
        pageOf({ role: "tool", text: "ls", toolOutcome: "failed" }),
      ).messages[0]?.toolOutcome,
    ).toBe("failed");
    expect(
      sessionHistoryReadResultSchema.parse(pageOf({ role: "tool", text: "" }))
        .messages[0]?.toolOutcome,
    ).toBeUndefined();
    expect(() =>
      sessionHistoryReadResultSchema.parse(
        pageOf({ role: "assistant", text: "Done.", toolOutcome: "succeeded" }),
      ),
    ).toThrow();
    expect(() =>
      sessionHistoryReadResultSchema.parse(
        pageOf({ role: "tool", text: "ls", toolOutcome: "unknown" }),
      ),
    ).toThrow();
  });

  it("marks a compaction in the history, with or without the summary the executor kept", () => {
    expect(
      sessionHistoryReadResultSchema.parse(
        pageOf({ role: "compaction", text: "" }),
      ).messages[0]?.role,
    ).toBe("compaction");
    expect(
      sessionHistoryReadResultSchema.parse(
        pageOf({ role: "compaction", text: "The summary." }),
      ).messages[0]?.text,
    ).toBe("The summary.");
    expect(() =>
      sessionHistoryReadResultSchema.parse(
        pageOf({ role: "system", text: "" }),
      ),
    ).toThrow();
  });

  it("names the source Session of a user message that carried a context handoff, by its ID alone", () => {
    expect(
      sessionHistoryReadResultSchema.parse(
        pageOf({
          handoffFrom: "session_source",
          role: "user",
          text: "what next",
        }),
      ).messages[0]?.handoffFrom,
    ).toBe("session_source");
    ["", "session source", { sessionId: "session_source" }].forEach(
      (handoffFrom) => {
        expect(() =>
          sessionHistoryReadResultSchema.parse(
            pageOf({ handoffFrom, role: "user", text: "what next" }),
          ),
        ).toThrow();
      },
    );
  });

  it("takes host authority and a permission mode for an adoption only together and per executor", () => {
    const base = {
      commandId: "command_01",
      executor: "claude-code",
      nativeId,
      workspaceId: "workspace_01",
    };
    expect(
      sessionAdoptPreviewParametersSchema.parse({
        ...base,
        hostAuthority: true,
        permission: "acceptEdits",
      }).permission,
    ).toBe("acceptEdits");
    [
      { ...base, permission: "acceptEdits" },
      { ...base, hostAuthority: true, permission: "on-request" },
      { ...base, hostAuthority: false },
    ].forEach((invalid) => {
      expect(() =>
        sessionAdoptPreviewParametersSchema.parse(invalid),
      ).toThrow();
    });
    expect(
      sessionAdoptPreviewResultSchema.parse({
        ...adoptPreview,
        hostAuthority: true,
        permission: "plan",
      }).hostAuthority,
    ).toBe(true);
  });

  it("takes a role, labels and a title for an adoption, as session create does", () => {
    const base = {
      commandId: "command_01",
      executor: "claude-code",
      nativeId,
      workspaceId: "workspace_01",
    };
    const manager = {
      ...base,
      labels: { owner: "ana" },
      role: "orchestrator",
      title: "app · ana",
    };
    expect(sessionAdoptPreviewParametersSchema.parse(manager)).toEqual(manager);
    expect(
      sessionAdoptPreviewResultSchema.parse({ ...adoptPreview, ...manager }),
    ).toMatchObject({ labels: { owner: "ana" }, role: "orchestrator" });
    [
      { ...base, role: "orchestrator" },
      { ...base, labels: { owner: "ana" }, role: "boss" },
      { ...base, labels: Object.fromEntries([["Owner", "ana"]]) },
      { ...base, labels: { owner: 7 } },
      { ...base, title: "" },
      { ...base, title: "t".repeat(81) },
    ].forEach((invalid) => {
      expect(() =>
        sessionAdoptPreviewParametersSchema.parse(invalid),
      ).toThrow();
    });
  });

  it("answers a preview for an adopted native session with the holder, no preview ID", () => {
    const adopted = {
      alreadyAdopted: { sessionId: "session_01" },
      executor: "codex-cli",
      method: "session.adopt.preview",
      nativeId,
    };
    expect(sessionAdoptAlreadyAdoptedSchema.parse(adopted)).toEqual(adopted);
    expect(() =>
      sessionAdoptAlreadyAdoptedSchema.parse({
        ...adopted,
        previewId: `adopt_${"p".repeat(43)}`,
      }),
    ).toThrow();
    expect(() => sessionAdoptPreviewResultSchema.parse(adopted)).toThrow();
    expect(ALREADY_ADOPTED_ERROR_CODE).toBe("already_adopted");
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
        previewId: `other_${"p".repeat(43)}`,
      }),
    ).toThrow();
    expect(() =>
      sessionAdoptConfirmParametersSchema.parse({
        inputDigest: "not-a-digest",
        previewId: adoptPreview.previewId,
      }),
    ).toThrow();
    expect(
      sessionAdoptConfirmParametersSchema.parse({
        inputDigest: adoptPreview.inputDigest,
        previewId: adoptPreview.previewId,
      }),
    ).toEqual({
      inputDigest: adoptPreview.inputDigest,
      previewId: adoptPreview.previewId,
    });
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

  it("attaches by runtime and native id alone, and states who writes", () => {
    const attach = {
      attach: true,
      commandId: "command_01",
      cwd: "/work/app",
      executor: "claude-code",
      nativeId,
    };
    expect(sessionAdoptPreviewParametersSchema.parse(attach)).toEqual(attach);
    [
      { ...attach, attach: false },
      { ...attach, cwd: "work/app" },
      { ...attach, cwd: "" },
    ].forEach((invalid) => {
      expect(() =>
        sessionAdoptPreviewParametersSchema.parse(invalid),
      ).toThrow();
    });
    expect(
      sessionAdoptPreviewResultSchema.parse({
        ...adoptPreview,
        liveness: "live",
        livenessEvidence: "pid-record",
        writer: "external",
      }).writer,
    ).toBe("external");
    expect(sessionAdoptPreviewResultSchema.parse(adoptPreview).writer).toBe(
      undefined,
    );
    expect(() =>
      sessionAdoptPreviewResultSchema.parse({
        ...adoptPreview,
        writer: "both",
      }),
    ).toThrow();
    expect(sessionWriterSchema.safeParse("maia").success).toBe(true);
    expect(SESSION_READ_ONLY_ERROR_CODE).toBe("session_read_only");
    expect(SESSION_DETACHED_ERROR_CODE).toBe("session_detached");
  });

  it("releases a claim by one sealed preview, with a receipt on the Session", () => {
    const change = { commandId: "command_01", sessionId: "session_01" };
    const sealed = {
      inputDigest: "a".repeat(64),
      proof: "p".repeat(43),
      validUntil: later,
    };
    const attachment = {
      executor: "claude-code",
      nativeId,
      writer: "external",
    } as const;
    expect(sessionDetachPreviewParametersSchema.parse(change)).toEqual(change);
    expect(() =>
      sessionDetachPreviewParametersSchema.parse({ ...change, force: true }),
    ).toThrow();
    const previewed = {
      ...change,
      ...sealed,
      attachment,
      method: "session.detach.preview",
    } as const;
    expect(sessionDetachPreviewResultSchema.parse(previewed)).toEqual(
      previewed,
    );
    expect(
      sessionDetachConfirmParametersSchema.parse({ ...change, ...sealed }),
    ).toEqual({ ...change, ...sealed });
    [
      change,
      { ...change, ...sealed, proof: "short" },
      { ...change, ...sealed, inputDigest: digest },
    ].forEach((invalid) => {
      expect(() =>
        sessionDetachConfirmParametersSchema.parse(invalid),
      ).toThrow();
    });
    const confirmed = {
      attachment,
      commandId: "command_01",
      delivery: "new",
      method: "session.detach.confirm",
      receipt: receipt("session.detach.confirm", "session", "session_01"),
      sessionId: "session_01",
    } as const;
    expect(sessionDetachConfirmResultSchema.parse(confirmed)).toEqual(
      confirmed,
    );
    [
      { ...confirmed, sessionId: "session_02" },
      {
        ...confirmed,
        receipt: receipt("session.adopt.confirm", "session", "session_01"),
      },
      { ...confirmed, attachment: { ...attachment, writer: "nobody" } },
    ].forEach((invalid) => {
      expect(() => sessionDetachConfirmResultSchema.parse(invalid)).toThrow();
    });
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "session.detach.preview",
        parameters: change,
      }).method,
    ).toBe("session.detach.preview");
    expect(localNodeSuccessResultSchema.parse(confirmed).method).toBe(
      "session.detach.confirm",
    );
  });

  it("journals an attach and a detach as ids and codes, with no text", () => {
    const changed = {
      holder: "external",
      nativeId,
      reason: "attach",
      runtime: "claude-code",
      sessionId: "session_01",
    };
    expect(sessionAttachmentChangedSchema.parse(changed)).toEqual(changed);
    [
      { ...changed, reason: "handoff" },
      { ...changed, holder: "another" },
      { ...changed, prompt: "hello" },
    ].forEach((invalid) => {
      expect(() => sessionAttachmentChangedSchema.parse(invalid)).toThrow();
    });
    (["session.attached", "session.detached"] as const).forEach((kind) => {
      const registered = findEventKind(kind);
      expect(registered).toMatchObject({
        exposure: "internal",
        source: "session",
      });
      expect(registered?.payloadSchema?.safeParse(changed).success).toBe(true);
      expect(
        registered?.payloadSchema?.safeParse({ ...changed, text: "hi" })
          .success,
      ).toBe(false);
    });
  });

  it("keeps mutations human-only and exposes metadata reads to coordinators", () => {
    expect(agentExposureOf("discovery.sessions.list").access).toBe(
      "unsupported",
    );
    expect(agentExposureOf("session.history.read").access).toBe("unsupported");
    (
      [
        "session.adopt.confirm",
        "session.adopt.preview",
        "session.detach.confirm",
        "session.detach.preview",
      ] as const
    ).forEach((method) => {
      expect(agentExposureOf(method).access).toBe("human-only");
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
